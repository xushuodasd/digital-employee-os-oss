export const topicIds = ['self-intro', 'morning-routine', 'cafe-order', 'project-update'] as const;

export type TopicId = (typeof topicIds)[number];

export type Topic = {
  id: TopicId;
  name: string;
  nameEn: string;
  level: string;
  targetSeconds: number;
  prompt: string;
  focus: readonly string[];
  sampleTranscript: string;
};

const selfIntro: Topic = {
  id: 'self-intro',
  name: '自我介绍',
  nameEn: 'Introduce yourself',
  level: 'A2 · 入门',
  targetSeconds: 60,
  prompt:
    'Introduce yourself in about 60 seconds. Say your name, what you do, one thing you enjoy, and why you are practising English.',
  focus: ['姓名与角色', '一项兴趣', '练习英语的原因'],
  sampleTranscript:
    'Hello, my name is Lin. I work as a product assistant in Beijing. I usually start my day by checking messages and planning three important tasks. In my free time I enjoy hiking and taking photos. I am practising English because I want to join online meetings with more confidence.',
};

const morningRoutine: Topic = {
  id: 'morning-routine',
  name: '早晨安排',
  nameEn: 'Describe your morning',
  level: 'A2 · 入门',
  targetSeconds: 45,
  prompt:
    'Describe your usual morning from waking up to arriving at work or study. Include two habits that help your day go smoothly.',
  focus: ['起床到出门的顺序', '两个有帮助的习惯', '时间与地点'],
  sampleTranscript:
    'On weekdays I wake up at seven and drink a glass of water. I spend ten minutes stretching, then I make a simple breakfast with eggs and fruit. I leave home at eight and listen to a short podcast on the way to work. I try to keep the morning calm and predictable.',
};

const cafeOrder: Topic = {
  id: 'cafe-order',
  name: '点单与结账',
  nameEn: 'Order at a cafe',
  level: 'A2 · 入门',
  targetSeconds: 40,
  prompt:
    'You are ordering breakfast at a cafe. Ask for one drink and one food item, check the total, and choose how to pay.',
  focus: ['礼貌点单', '确认总价', '选择支付方式'],
  sampleTranscript:
    'Good morning. Could I have a medium latte with oat milk, please? I would also like a cheese sandwich, but without onion if possible. How much is that in total? I will pay by card. Thank you. Could I get a receipt as well?',
};

const projectUpdate: Topic = {
  id: 'project-update',
  name: '项目进展',
  nameEn: 'Give a project update',
  level: 'B1 · 进阶',
  targetSeconds: 60,
  prompt:
    'Give a 60-second project update to your team. Cover what is finished, one open risk, and what happens next.',
  focus: ['已完成事项', '一个待解决风险', '下一步安排'],
  sampleTranscript:
    'Here is a quick update on the onboarding project. The design review is complete, and the engineering team has started the first two screens. We finished testing earlier than planned, but one accessibility issue is still open. Next week we will run a small pilot with ten users and review the results on Friday.',
};

export const defaultTopic = selfIntro;

export const topics: readonly Topic[] = [selfIntro, morningRoutine, cafeOrder, projectUpdate];

const topicMap = new Map<TopicId, Topic>(topics.map((topic) => [topic.id, topic]));

export function isTopicId(value: unknown): value is TopicId {
  return typeof value === 'string' && topicIds.some((id) => id === value);
}

export function topicById(id: TopicId): Topic {
  return topicMap.get(id) ?? selfIntro;
}
