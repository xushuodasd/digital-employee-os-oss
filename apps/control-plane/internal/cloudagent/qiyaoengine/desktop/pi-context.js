(() => {
  'use strict';

  const compactAtChars=300000,compactAtMessages=130;
  const textSlice=(value,limit)=>value.length<=limit?value:
    value.slice(0,Math.ceil(limit*0.7))+'\n[其余内容省略]\n'+value.slice(-Math.ceil(limit*0.3));

  function wireCost(message,toWire){
    const wire=toWire(message);
    const text=JSON.stringify(wire);
    const unicode=text.match(/[^\x00-\x7f]/g)?.length||0;
    const images=Array.isArray(wire.content)?wire.content.filter(part=>part.type==='image').length:0;
    const modelCost=QyPiCore.estimateTokens(typeof message.content==='string'&&message.role==='assistant'?
      {...message,content:[{type:'text',text:message.content}]}:message);
    return {chars:text.length,tokens:8+Math.max(modelCost,Math.ceil((text.length-unicode)/3)+unicode+1024*images)};
  }

  function project(history,state){
    if(!state)return history;
    const visible=history.filter((message,index)=>index>=state.through||message.role==='system'||message.currentTask);
    const taskStart=history.findIndex(message=>message.currentTask);
    const lastSteering=history.findLastIndex(message=>message.role==='user'&&message.priorSteering);
    // A summary covering current work stands in for the compacted assistant and tool messages.
    const summarizesTask=taskStart>=0&&state.through>taskStart;
    const position=visible.findIndex(message=>message.role!=='system');
    visible.splice(position<0?visible.length:position,0,{role:'user',currentTask:summarizesTask,content:
      '以下是被压缩的历史记录，仅供理解已完成的工作和下一步。以本轮指示、实际工具回执和文件现状为准。\n'+state.summary});
    if(lastSteering>=0&&lastSteering<state.through&&taskStart>=0){
      // Keep the latest historical correction independently of the generated summary.
      const taskPosition=visible.findIndex(message=>message.currentTask);
      visible.splice(taskPosition,0,{role:'user',currentTask:true,content:
        '历史回合最后一条用户补充，仅供参考，以本轮要求为准。\n'+history[lastSteering].priorSteering});
    }
    return visible;
  }

  function summaryInput(messages,limit){
    const perMessage=Math.max(32,Math.floor(limit/messages.length)-60);
    return messages.map(message=>{
      if(typeof message.content==='string')
        return {...message,content:[{type:'text',text:textSlice(message.content,perMessage)}]};
      const blocks=message.content.filter(part=>part.type==='text'||part.type==='toolCall');
      const perBlock=Math.max(24,Math.floor(perMessage/Math.max(1,blocks.length)));
      const content=blocks.map(part=>{
        if(part.type==='text')return {...part,text:textSlice(part.text,perBlock)};
        const args=part.arguments||{};
        const text=JSON.stringify(args);
        return {...part,arguments:text.length<=perBlock?args:{
          ...(typeof args.path==='string'?{path:textSlice(args.path,perBlock)}:{}),
          snippet:textSlice(text,perBlock)
        }};
      });
      return {...message,content};
    });
  }

  async function compact(history,state,{contextWindow,maxOutputTokens,tools,toWire,ask,signal,onCompaction}){
    const window=contextWindow||32768;
    const output=Math.min(maxOutputTokens||8192,Math.max(256,Math.floor(window/8)));
    const reserve=Math.min(16384,output+Math.floor(window/10));
    const settings={enabled:true,reserveTokens:reserve};
    const visible=project(history,state);
    let chars=0,tokens=16+Math.ceil(JSON.stringify(tools).length/3);
    for(const message of visible){const cost=wireCost(message,toWire);chars+=cost.chars;tokens+=cost.tokens;}
    if(!QyPiCore.shouldCompact(tokens,window,settings)&&chars<compactAtChars&&visible.length<compactAtMessages)return state;

    const fallbackFits=tokens<=window-output&&chars<compactAtChars&&visible.length<compactAtMessages;
    const start=state?.through||0;
    let through=start,count=visible.length;
    const removed=[];
    for(let i=start;i<history.length;){
      const first=history[i];
      let end=i+1;
      // An assistant's tool call and all of its replies travel together.
      while(end<history.length&&history[end].role==='toolResult')end++;
      if(first.role!=='system'&&!first.currentTask){
        for(const message of history.slice(i,end)){
          const cost=wireCost(message,toWire);
          chars-=cost.chars;
          tokens-=cost.tokens;
          count--;
          removed.push(message);
        }
        through=end;
      }
      i=end;
      if(removed.length&&chars<compactAtChars*0.65&&count<compactAtMessages*0.65&&tokens<(window-reserve)*0.65)break;
    }
    if(through===start)return state;

    const maxTokens=Math.min(maxOutputTokens||1536,1536,Math.max(128,Math.floor(window/5)));
    const sourceLimit=Math.min(24000,Math.max(100,Math.floor(window*0.4)-300));
    onCompaction?.();
    const summary=await QyPiCore.generateSummary(
      summaryInput(removed,sourceLimit),
      {},undefined,undefined,undefined,signal,
      '用原对话的语言，简洁到 '+Math.max(60,Math.floor(maxTokens/2))+' 字以内。保留任务目标、关键路径、已完成和待办，只有工具回执能确认操作完成。',
      state?textSlice(state.summary,Math.floor(window*0.13)):undefined,undefined,
      (_,context)=>({result:async()=>{
        signal.throwIfAborted();
        const batch=context.messages.map(message=>toWire({...message,content:
          typeof message.content==='string'?message.content:message.content.map(part=>part.text).join('\n')}));
        let result=await ask(batch,[],()=>{},{maxTokens});
        if(result.finish==='length'&&!fallbackFits){
          const last=batch.at(-1);
          const shorter=[...batch.slice(0,-1),{...last,content:last.content+
            '\n输出一个极短的进度段落，省略空栏目和重复事实，控制在 '+Math.max(40,Math.floor(maxTokens/4))+' 字以内。'}];
          result=await ask(shorter,[],()=>{},{maxTokens});
        }
        signal.throwIfAborted();
        if(!result.text?.trim()||result.toolCalls?.length||(result.finish&&!['stop','length'].includes(result.finish)))
          throw Error('模型没有返回可用的上下文摘要。');
        return {stopReason:result.finish==='length'?'length':'stop',content:[{type:'text',text:result.text.trim()}]};
      }})
    ).catch(error=>{
      signal.throwIfAborted();
      if(fallbackFits)return null;
      throw Error('上下文压缩没有完成，可以从已保存的进度继续。',{cause:error});
    });
    return summary?{through,summary}:state;
  }

  globalThis.QyPiContext=Object.freeze({compact,project});
})();
