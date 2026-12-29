import {
  FileText,
  FileSpreadsheet,
  FileImage,
  Presentation,
  Globe,
  StickyNote,
  BookOpenText,
  FileCode2,
} from "lucide-react";
import { isSessionImage, type SessionFileKind } from "@cocraft/protocol";

export function roomFile(kind: SessionFileKind | null, title: string) {
  if (!kind) return { group: "便签", type: "note", label: "便签", icon: StickyNote };
  if (isSessionImage(kind))
    return { group: "图片", type: "image", label: kind.toUpperCase(), icon: FileImage };
  if (kind === "xlsx")
    return { group: "表格", type: "sheet", label: "Excel", icon: FileSpreadsheet };
  if (kind === "pptx")
    return { group: "演示文稿", type: "slide", label: "PowerPoint", icon: Presentation };
  if (kind === "html") return { group: "网页", type: "web", label: "网页", icon: Globe };
  if (kind === "pdf") return { group: "文档", type: "pdf", label: "PDF", icon: FileText };
  if (kind === "docx") return { group: "文档", type: "word", label: "Word", icon: FileText };
  if (/\.(?:mdx?|markdown|mdown)$/i.test(title))
    return { group: "文档", type: "markdown", label: "Markdown", icon: BookOpenText };
  if (
    /\.(?:css|scss|js|jsx|ts|tsx|mjs|py|go|rs|java|kt|swift|c|h|cpp|sh|zsh|sql|vue|svelte|json|xml|ya?ml)$/i.test(
      title,
    )
  )
    return {
      group: "文档",
      type: "code",
      label: title.split(".").pop()!.toUpperCase(),
      icon: FileCode2,
    };
  return { group: "文档", type: "text", label: "文本", icon: FileText };
}
