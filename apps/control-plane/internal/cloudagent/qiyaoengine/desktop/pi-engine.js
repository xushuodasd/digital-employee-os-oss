/* Pi owns turn sequencing, tool validation and tool-result feedback. The native
   host streams the user's configured provider and keeps its key out of WebView. */
(() => {
  'use strict';
  function wireMessage(message) {
    if (message.role === 'toolResult') return {
      role:'tool', tool_call_id:message.toolCallId,
      content:message.content.map(part=>part.text).join('\n')
    };
    if (message.role === 'user' && Array.isArray(message.content)) return {role:'user',content:message.content};
    if (typeof message.content === 'string') return {role:message.role,content:message.content};
    const result = {role:'assistant',content:message.content.filter(p=>p.type==='text').map(p=>p.text).join('')};
    const calls = message.content.filter(p=>p.type==='toolCall');
    if (calls.length) result.tool_calls = calls.map(p=>({
      id:p.id,type:'function',function:{name:p.name,arguments:p.rawArguments ?? JSON.stringify(p.arguments)}
    }));
    if (message.reasoning !== undefined) result.reasoning_content=message.reasoning;
    return result;
  }

  function tool(name, description, fields, execute, optional=[]) {
    const properties=Object.fromEntries(Object.entries(fields).map(([key,desc])=>[key,{
      type:'string',description:desc,minLength:(name==='edit_text_file'&&key==='after')||(name==='write_text_file'&&key==='text')||(name.endsWith('_fill')&&key==='value')?0:1
    }]));
    return {name,label:name,description,parameters:{type:'object',properties,required:Object.keys(fields).filter(key=>!optional.includes(key)),additionalProperties:false},
      async execute(id,args,signal) {
        signal.throwIfAborted();
        const value=await execute(args);
        return {content:[{type:'text',text:JSON.stringify(value)}],details:{}};
      }
    };
  }

  const commandTools=new Set(['run_project_command','run_child_check']);
  const mutations=new Set(['write_text_file','edit_text_file','rename_file','create_folder','write_workbook_cells',...commandTools,'browser_click','browser_fill','desktop_click','desktop_fill','delegate_project_work']);
  const codingQuestion='ask_coding_question';
  const readsBeforeQuestion=new Set(['list_files','find_files','read_text_file','file_info','search_project_text','read_project_lines','inspect_project_git','inspect_coding_delivery','read_coding_skill',
    'preview_project_patch','project_diagnostics']);
  const readOnlyTools=new Set([...readsBeforeQuestion,'validate_project_spec',
    'list_workbook_sheets','read_workbook_range','search_workspace','search_documents','read_document']);
  const readOnlyTool=name=>readOnlyTools.has(name);
  const incompleteFinish=finish=>finish==='length'||finish==='content_filter'||finish==='tool_protocol_error';
  const toolText=text=>({content:[{type:'text',text}],details:{}});
  const progressSaved=message=>Object.assign(Error(message),{code:'pi_progress_saved'});
  function orderedArgument(value){
    if(Array.isArray(value))return value.map(orderedArgument);
    if(!value||typeof value!=='object')return value;
    return Object.fromEntries(Object.keys(value).sort().map(key=>[key,orderedArgument(value[key])]));
  }
  function mutationKey(name,args,root) {
    if(name.startsWith('mcp_'))return JSON.stringify([name,Object.entries(orderedArgument(args))]);
    if(name==='apply_project_patch'){
      const patchPath=value=>value.replaceAll('/','\\').replace(/[A-Z]/g,letter=>letter.toLowerCase());
      const edits=args.edits.map(edit=>({...edit,path:patchPath(edit.path)}));
      return JSON.stringify([name,patchPath(root||'').replace(/\\+$/,''),orderedArgument({...args,edits})]);
    }
    let path=args.path?.trim().replace(/\//g,'\\');
    if(path&&root&&!/^(?:[a-z]:|\\)/i.test(path))path=root+'\\'+path;
    path=path?.replace(/[\\]+/g,'\\').split('\\').filter(part=>part!=='.').join('\\').toLowerCase();
    const normalized={...args};
    if(path!==undefined)normalized.path=path;
    if(name==='rename_file')normalized.name=args.name.toLowerCase();
    if(name==='call_approved_mcp'&&typeof args.json_arguments==='string'){
      try{normalized.json_arguments=JSON.stringify(orderedArgument(JSON.parse(args.json_arguments)));}catch{/* Invalid arguments do not dispatch. */}
    }
    return JSON.stringify([name,Object.keys(normalized).sort().map(key=>[key,normalized[key]])]);
  }
  const taskMessage=message=>message.role==='user'?{...message,currentTask:true}:message;

  function userBatchStart(messages,end=messages.length) {
    let start=end-1;
    while(start>=0&&messages[start].role!=='user')start--;
    while(start>0&&messages[start-1].role==='user')start--;
    return start;
  }

  function initialHistory(messages) {
    const start=userBatchStart(messages);
    return messages.map((message,index)=>{
      const entry={...message,timestamp:Date.now()};
      return start>=0&&index>=start?taskMessage(entry):entry;
    });
  }

  function recoverState(checkpoint,resumeSteering) {
    const history=[];
    const saved=checkpoint.messages;
    const restoredTurns=new Map();
    const compactedThrough=checkpoint.compaction?.through||0;
    let through=0,legacyStart=-1;
    if(!saved.some(message=>message.currentTask)){
      // Legacy checkpoints store earlier answers as text, and generated turns with Pi metadata.
      const firstResponse=saved.findIndex(message=>message.role==='assistant'&&
        message.provider==='qiyao'&&message.api==='openai-completions');
      legacyStart=userBatchStart(saved,firstResponse<0?saved.length:firstResponse);
    }
    for(let index=0;index<saved.length;index++){
      const assistant=saved[index],turn=index+1;
      history.push(legacyStart>=0&&index>=legacyStart?taskMessage(assistant):assistant);
      if(assistant.role==='assistant'&&assistant.stopReason==='toolUse'){
        if(history.length!==turn)restoredTurns.set(turn,history.length);
        const existing=new Map();
        while(saved[index+1]?.role==='toolResult'){
          const result=saved[++index];
          existing.set(result.toolCallId,result);
        }
        for(const call of assistant.content.filter(part=>part.type==='toolCall')){
          const previous=existing.get(call.id);
          if(previous){history.push(previous);continue;}
          const receipt=checkpoint.receipts.findLast(item=>item.turn===turn&&item.id===call.id);
          const result=receipt?.result||toolText(receipt?.error||(receipt?.key?'没有收到执行回执。先检查现状，当前恢复不会重放任何写入或命令。':'此调用在中断前未确认完成。请先检查任务进度，再继续。'));
          history.push({role:'toolResult',toolCallId:call.id,toolName:call.name,...result,isError:!receipt?.result,timestamp:Date.now()});
        }
      }
      if(turn<=compactedThrough)through=history.length;
    }
    const seen=new Set(history.filter(message=>message.role==='user').map(message=>message.steerId));
    for(const message of resumeSteering){
      if(message.role!=='user'||!message.steerId||seen.has(message.steerId))continue;
      history.push(taskMessage(message));
      seen.add(message.steerId);
    }
    return {history,receipts:checkpoint.receipts.map(item=>restoredTurns.has(item.turn)?{...item,turn:restoredTurns.get(item.turn)}:item),
      compaction:checkpoint.compaction&&{...checkpoint.compaction,through}};
  }

  function usefulResult(result) {
    if (result?.isError || !result?.content?.length) return false;
    const text=result.content.find(part=>part.type==='text'&&part.text)?.text;
    if (!text) return false;
    if (text[0]!=='{' && text[0]!=='[') return true;
    try {
      const value=JSON.parse(text);
      if (Array.isArray(value)) return value.length>0;
      return !(value?.notExecuted||value?.denied||value?.blocked||value?.isError||value?.ok===false||
        (Array.isArray(value?.results)&&value.results.length===0));
    } catch { return true; }
  }

  function retryableModelError(error){
    if(error?.code)return ['stream_interrupted','connection_interrupted','service_unavailable'].includes(error.code);
    const message=String(error?.message||error);
    return /远程服务返回 HTTP (50[0234]|52[045])\b|服务连接已中断|回复传输中断/.test(message);
  }

  async function requestModel(ask,batch,tools,chunk,signal,onRetry,summary,currentTaskStart){
    let hasText=false;
    const idempotencyKey=globalThis.crypto?.randomUUID?.();
    const result=await QyPiCore.retryAssistantCall(async()=>{
      signal.throwIfAborted();
      try{
        const reply=await ask(batch,tools,text=>{if(text)hasText=true;chunk(text);},summary,idempotencyKey,currentTaskStart);
        return {stopReason:'stop',reply};
      }catch(error){
        signal.throwIfAborted();
        const transient=retryableModelError(error)?'stream disconnected before completion':'';
        return {stopReason:'error',errorMessage:hasText?'':transient,error};
      }
    },{enabled:true,maxRetries:1,baseDelayMs:500},signal,{onRetryScheduled:onRetry});
    signal.throwIfAborted();
    if(result.stopReason==='error')throw result.error;
    return result.reply;
  }

  async function run({messages,tools,ask,signal,model,onChunk,onTurn,onToolEvent,checkpoint,onCheckpoint,root,maxTurns=8,extraWindows=0,
    limits={},onCompaction,onRetry,steering,followUp,resumeSteering=[],pauseWhen,pauseRequested,completionFeedback}) {
    let turns=0,actualModel=model,finish='';
    let extensions=0,extendedAt=0,lastProgressTurn=0;
    const declarations=tools.map(({name,description,parameters})=>({name,description,parameters}));
    const toolLabels=new Map(tools.filter(tool=>tool.label&&tool.label!==tool.name).map(tool=>[tool.name,tool.label]));
    const canAskCodingQuestion=tools.some(tool=>tool.name===codingQuestion);
    const {history,receipts,compaction:savedCompaction}=checkpoint?recoverState(checkpoint,resumeSteering):
      {history:initialHistory(messages),receipts:[]};
    let previous=receipts.slice();
    const successful=new Set(receipts.filter(item=>item.key&&item.result).map(item=>item.key));
    let runMessages=history,saveError,lastModelError,compaction=savedCompaction,waitForUser;
    const paused=()=>progressSaved('已暂停后续写入，已开始的操作和回执已保存。可继续任务。');
    const pauseBlocks=name=>pauseRequested?.()&&!readOnlyTool(name);
    const blockedByPause='用户已暂停后续写入，此工具尚未派发。';
    async function save(){
      if(saveError)throw saveError;
      try{
        await onCheckpoint?.({messages:runMessages,receipts,...(compaction?{compaction}:{}),...(waitForUser?{waitForUser}:{})});
      }catch(error){saveError=error;throw error;}
    }
    function recordQuestion(result){
      if(result?.details?.waitForUser)waitForUser=result.details.waitForUser;
      return result;
    }
    const guarded=tools.map(t=>({...t,async execute(id,args,toolSignal,onUpdate){
      if(saveError)throw saveError;
      toolSignal.throwIfAborted();
      if(pauseBlocks(t.name))throw Error(blockedByPause);
      if(!onCheckpoint)return recordQuestion(await t.execute(id,args,toolSignal,onUpdate));
      const item={id,turn:runMessages.length};
      if(mutations.has(t.name)||(typeof t.mutation==='function'?t.mutation(args):t.mutation===true)){
        item.key=mutationKey(t.name,args,root);
        // Every new UI audit explicitly approves a new server and browser run against the current files.
        const matches=entry=>entry.key===item.key&&entry.result&&(t.name!=='run_project_ui_audit'||entry.id===id);
        const old=compaction&&receipts.findLast(entry=>entry.turn<=compaction.through&&matches(entry))||
          previous.findLast(matches);
        if(old){
          const annotated=commandTools.has(t.name)&&!old.reusedChildCheck;
          item.result=annotated?{
            ...old.result,content:[...old.result.content,{type:'text',text:'这是已保存的命令回执，本轮没有重新运行。若文件此后有改动，这条结果不能用于确认当前版本通过检查。'}]
          }:old.result;
          if(t.name==='run_child_check')item.reusedChildCheck=true;
        }
        else if(receipts.some(entry=>entry.key&&!entry.result&&!entry.error))throw Error('有文件操作或命令尚未确认。可以读取检查，写入需另发一条明确指令。');
        receipts.push(item);
        try{await save();}catch(error){receipts.pop();throw error;}
        if(old)return item.result;
        if(toolSignal.aborted||pauseBlocks(t.name)){
          item.error=toolSignal.aborted?'此操作在停止前未派发。':blockedByPause;
          await save();
          toolSignal.throwIfAborted();
          throw Error(item.error);
        }
      }
      toolSignal.throwIfAborted();
      let result;
      try{result=recordQuestion(await t.execute(id,args,toolSignal,onUpdate));}catch(error){
        if(item.key&&error?.confirmedToolFailure){item.error=error.message;await save();}
        throw error;
      }
      item.result=result;
      if(!item.key)receipts.push(item);
      await save();
      if(extraWindows>0&&usefulResult(result)){
        const key=item.key||mutationKey(t.name,args,root);
        if(!successful.has(key)){successful.add(key);lastProgressTurn=turns;}
      }
      return result;
    }}));
    function streamProvider(_,context) {
      signal.throwIfAborted();
      if(saveError)throw saveError;
      const preceding=context.messages.slice();
      const events=QyPiCore.createAssistantMessageEventStream();
      const partial={role:'assistant',model,api:'openai-completions',provider:'qiyao',timestamp:Date.now(),content:[],stopReason:'stop'};
      events.push({type:'start',partial});
      const chunk=text=>{
        if(signal.aborted||!text)return;
        if(!partial.content.length)partial.content.push({type:'text',text:''});
        partial.content[0].text+=text;
        events.push({type:'text_delta',contentIndex:0,delta:text,partial});
      };
      (async()=>{
        try {
          runMessages=preceding;
          await save();
          signal.throwIfAborted();
          if(pauseRequested?.())throw paused();
          const limit=typeof maxTurns==='function'?maxTurns():maxTurns;
          const continued=turns>=limit*(extensions+1);
          if(continued){
            if(!onCheckpoint)throw Error('助理已达到本次步骤上限。');
            if(receipts.some(item=>item.key&&!item.result&&!item.error))
              throw progressSaved('有操作的结果尚未确认。进度已保存，请先核对结果。');
            if(extensions>=extraWindows)
              throw progressSaved('本次已用完自动执行的步骤。进度已保存，可以继续任务。');
            if(lastProgressTurn<=extendedAt||turns-lastProgressTurn>1)
              throw progressSaved('最近几步没有取得新的工具结果。进度已保存，可以补充下一步或继续任务。');
            extensions++;extendedAt=turns;
            previous=receipts.slice();
          }
          turns++;
          onTurn?.({continued});
          const next=await QyPiContext.compact(preceding,compaction,{
            ...limits,tools:declarations,toWire:wireMessage,
            ask:(batch,tools,chunk,summary)=>requestModel(ask,batch,tools,chunk,signal,onRetry,summary),
            signal,onCompaction
          });
          if(next!==compaction){compaction=next;await save();}
          const projected=QyPiContext.project(preceding,compaction).filter(message=>message.role!=='system'||message.content);
          if(pauseRequested?.())throw paused();
          const currentTaskStart=projected.findIndex(message=>message.currentTask);
          const batch=projected.map(wireMessage);
          const reply=await requestModel(ask,batch,declarations,chunk,signal,onRetry,undefined,currentTaskStart>=0?currentTaskStart:undefined);
          signal.throwIfAborted();
          actualModel=reply.model||model;
          finish=reply.finish;
          const calls=incompleteFinish(finish)?[]:reply.toolCalls||[];
          const ids=new Set();
          partial.content=reply.text?[{type:'text',text:reply.text}]:[];
          for (const c of calls) {
            if(!c.id||ids.has(c.id)||!c.function?.name)throw Error('模型返回了无效的工具调用。');
            ids.add(c.id);
            let args;
            try {args=JSON.parse(c.function.arguments);}catch{args=null;}
            partial.content.push({type:'toolCall',id:c.id,name:c.function.name,arguments:args,rawArguments:c.function.arguments});
          }
          partial.reasoning=reply.reasoning;
          partial.stopReason=incompleteFinish(finish)?'length':calls.length?'toolUse':'stop';
          if(calls.length){runMessages=[...preceding,partial];await save();}
          events.push({type:'done',reason:partial.stopReason,message:partial});
        } catch(error) {
          lastModelError=error;
          events.push({type:'error',error:{...partial,stopReason:signal.aborted?'aborted':'error',errorMessage:error.message}});
        } finally {events.end();}
      })();
      return events;
    }
    const taskMessages=take=>take&&(async()=>(await take()||[]).map(taskMessage));
    let closingText='';
    const transcript=await QyPiCore.runAgentLoop(history,{messages:[],tools:guarded},{
      model:{provider:'qiyao',id:model},convertToLlm:m=>m,toolExecution:'sequential',
      getSteeringMessages:taskMessages(steering),getFollowUpMessages:async()=>{
        const queued=(await followUp?.()||[]).map(taskMessage);
        if(queued.length||!completionFeedback||!closingText)return queued;
        const note=await completionFeedback(closingText);
        return note?[{role:'system',content:note,timestamp:Date.now()}]:[];
      },
      beforeToolCall({assistantMessage,toolCall}){
        // A question can appear after an edit or approval in the same model response.
        // Only known local reads can proceed before the question is recorded.
        const waitsForQuestion=canAskCodingQuestion&&toolCall.name!==codingQuestion&&!readsBeforeQuestion.has(toolCall.name)&&
          assistantMessage.content.some(part=>part.type==='toolCall'&&part.name===codingQuestion);
        if(waitForUser||waitsForQuestion)return {block:true,reason:'等待用户答复，此工具尚未派发。'};
        if(pauseBlocks(toolCall.name))return {block:true,reason:blockedByPause};
      },
      async finishTurn({context,message}){
        if(completionFeedback)closingText=message.stopReason==='stop'?message.content.filter(part=>part.type==='text').map(part=>part.text).join(''):'';
        if(!waitForUser&&!pauseRequested?.())return;
        runMessages=context.messages.slice();
        await save();
        if(!waitForUser)throw paused();
        return {action:'end'};
      }
    },event=>{
      if(event.type==='tool_execution_start'||event.type==='tool_execution_end'){
        const toolLabel=toolLabels.get(event.toolName);
        onToolEvent?.(toolLabel?{...event,toolLabel}:event);
      }
      if(event.type==='message_update'&&event.assistantMessageEvent.type==='text_delta')onChunk?.(event.assistantMessageEvent.delta);
    },signal,streamProvider);
    if(saveError)throw saveError;
    signal.throwIfAborted();
    const final=transcript.findLast(m=>m.role==='assistant');
    if(!final||final.stopReason==='error'||final.stopReason==='aborted')throw lastModelError||Error(final?.errorMessage||'助理没有返回结果。');
    const text=final.content.filter(p=>p.type==='text').map(p=>p.text).join('');
    if(waitForUser)return {text,model:actualModel,waitForUser};
    if(incompleteFinish(finish))return {text,model:actualModel,finish};
    if(!text.trim())throw Error('模型没有返回最终答复。');
    waitForUser=await pauseWhen?.(text);
    if(waitForUser){
      runMessages=transcript;
      await save();
      signal.throwIfAborted();
      return {text,model:actualModel,waitForUser};
    }
    return {text,model:actualModel};
  }
  globalThis.QyPi=Object.freeze({run,tool,incompleteFinish,retryableModelError,readOnlyTool});
})();
