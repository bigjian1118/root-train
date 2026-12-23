// 文章预设分类：教师发布时可选预设或输入自定义类别；
// 学生端筛选项 = 预设分类 + 后端返回的已存在自定义分类。
export const ARTICLE_CATEGORIES = [
  '情绪调适',
  '学习适应',
  '人际交往',
  '自我成长',
  '睡眠与用机',
  '心理求助',
] as const;

export const DEFAULT_ARTICLE_CATEGORY = ARTICLE_CATEGORIES[0];

export const FALLBACK_ARTICLE_CATEGORY = '未分类';
