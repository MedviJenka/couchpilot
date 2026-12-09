import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { useJobDrawer } from "../lib/nav";

/** Claude output -> safe markdown (no raw HTML). "#1234" outside code becomes a link that opens the job drawer. */
function linkJobRefs(text: string): string {
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => (i % 2 ? part : part.replace(/(^|[^\w&/[#])#(\d{2,8})\b/g, "$1[#$2](job:$2)")))
    .join("");
}

export function Markdown({ text }: { text: string }) {
  const { open } = useJobDrawer();
  return (
    <div className="prose-cp text-[14px] text-ink">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => (url.startsWith("job:") ? url : defaultUrlTransform(url))}
        components={{
          a({ href, children }) {
            if (href?.startsWith("job:")) {
              const id = Number(href.slice(4));
              return (
                <button
                  type="button"
                  onClick={() => open(id)}
                  className="rounded-md bg-accent-soft px-1 font-medium text-accent no-underline transition hover:brightness-110"
                >
                  {children}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
          table({ children }) {
            return (
              <div className="overflow-x-auto">
                <table>{children}</table>
              </div>
            );
          },
        }}
      >
        {linkJobRefs(text)}
      </ReactMarkdown>
    </div>
  );
}
