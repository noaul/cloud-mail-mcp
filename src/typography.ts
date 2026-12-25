export const fonts = {
  arial: "Arial,sans-serif",
  yahei: "'Microsoft YaHei','PingFang SC',sans-serif",
  simsun: "SimSun,'Songti SC',serif",
  times: "'Times New Roman',SimSun,serif",
};
export const templates = {
  daily: { fontFamily:"yahei", bodyFontSize:16, headingFontSize:20, lineHeight:1.6 },
  business: { fontFamily:"yahei", bodyFontSize:18, headingFontSize:24, lineHeight:1.8 },
  academic: { fontFamily:"times", bodyFontSize:16, headingFontSize:22, lineHeight:1.5 },
  notice: { fontFamily:"yahei", bodyFontSize:18, headingFontSize:26, lineHeight:1.8 },
} as const;
