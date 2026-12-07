export const starterPrompts = {
  text: { label: "写一段文字", prompt: "帮我写一段社区书交换活动的招募文案，语气轻松，120 字以内。" },
  image: { label: "构思一张图片", prompt: "帮我构思一张适合手机海报的插画：清晨的老城街巷，暖色调，顶部留白。" },
  web: { label: "起草一个网页", prompt: "给社区书交换活动写一份单页网站初稿，包含活动时间、地点和参与方式。" },
  document: { label: "起草一份文档", prompt: "把社区读书会写成一份 Markdown 活动方案，包含分工、准备清单和当天流程。" },
};

export type StarterPrompt = keyof typeof starterPrompts;
