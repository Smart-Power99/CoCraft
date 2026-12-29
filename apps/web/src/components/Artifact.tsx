import { useEffect, useState } from "react";
import { htmlSource } from "./LinkedPreview.tsx";

// Only embed generated code in an opaque sandbox. Never import it into the workbench.
export async function compileArtifact(source: string, diagram: boolean) {
  if (source.length > 200000) throw new Error("预览最多支持 20 万字符");
  const script = (js: string) => "<script>" + js.replace(/<\/script/gi, "<\\/script") + "</script>";
  const base =
    '<style>body{font:15px/1.6 system-ui;margin:20px}pre{white-space:pre-wrap;color:#b3261e}svg{max-width:100%;height:auto}</style><div id="root"><p style="font:15px system-ui;color:#606075;display:grid;place-items:center;min-height:calc(100vh - 40px);margin:0;background:#f6f6fa;border-radius:12px">交互作品 · 点击运行查看</p></div>' +
    script(
      'addEventListener("error",e=>{const note=document.createElement("pre");note.textContent=e.message;document.body.append(note)})',
    );
  if (diagram) {
    const { renderMermaidSVG } = await import("beautiful-mermaid");
    const dark = document.documentElement.classList.contains("dark");
    const bg = dark ? "#232327" : "#ffffff";
    const svg = renderMermaidSVG(source, { bg, fg: dark ? "#ededf1" : "#1c1c21" });
    return htmlSource(
      "<style>body{background:" +
        bg +
        ";margin:0;min-height:100vh;box-sizing:border-box;padding:16px;display:grid;place-items:center;grid-template-columns:minmax(0,1fr)}body>svg{width:min(100%,860px);height:auto;max-height:calc(100vh - 32px)}</style>" +
        svg,
      new Map(),
      "static",
      false,
    );
  }
  const [{ transform }, { default: runtime }] = await Promise.all([
    import("sucrase"),
    import("virtual:artifact-react"),
  ]);
  const { code } = transform(source, {
    transforms: ["typescript", "jsx", "imports"],
    production: true,
  });
  return htmlSource(
    base +
      script(runtime) +
      script(
        'const {React,createRoot}=ArtifactReact;const exports={};function require(name){if(name==="react")return React;if(name==="react-dom/client")return {createRoot};throw Error("无法离线加载 "+name)}\n' +
          "(function(){\n" +
          code +
          '\n;const View=exports.default??(typeof App!=="undefined"?App:null);if(!View)throw Error("请导出默认组件或定义 App");createRoot(document.getElementById("root")).render(React.createElement(View))})()',
      ),
    new Map(),
    "",
  );
}
export function Artifact({
  source,
  diagram,
  phone,
  name,
}: {
  source: string;
  diagram: boolean;
  phone: boolean;
  name: string;
}) {
  const [html, set] = useState("");
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    compileArtifact(source, diagram)
      .then((s) => {
        if (active) set(s);
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [source, diagram]);
  if (error)
    return (
      <p className="p-5 wrap-anywhere text-danger" role="alert">
        预览失败，请检查源码。{error}
      </p>
    );
  if (!html) return <div className="preview-loading" role="status" aria-label="准备预览" />;
  return (
    <div className="studio-stage" data-phone={phone}>
      <iframe
        title={name}
        sandbox={diagram ? "" : "allow-scripts"}
        referrerPolicy="no-referrer"
        srcDoc={html}
      />
    </div>
  );
}
