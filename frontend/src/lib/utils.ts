import { createCn } from "cn/config"

// Teach the class merger our type scale, or it reads text-label etc. as colours and drops them next to text-ink.
export const cn = createCn({
  extend: { classGroups: { "font-size": [{ text: ["display", "title", "body", "label", "small"] }] } },
})
