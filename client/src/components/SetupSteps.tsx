import { Copy } from "./ui";

function Cmd({ text }: { text: string }) {
  return (
    <div className="mt-1 flex items-start gap-2 rounded-lg bg-elev-2 p-2">
      <code className="flex-1 break-all text-[11.5px]">{text}</code>
      <Copy text={text} />
    </div>
  );
}

/** The one-time steps that open the remote database to the cockpit's one owner (USER_EMAIL). */
export function SetupSteps() {
  return (
    <details className="group rounded-xl border border-line p-3 text-[12.5px] text-ink-2">
      <summary className="cursor-pointer font-medium text-ink">One-time database setup (remote mode)</summary>
      <ol className="mt-2 list-decimal space-y-2 pl-5 leading-relaxed">
        <li>
          Apply the dashboard migration to the remote project (read access for the owner, the decision RPC and Realtime on <code>events</code>):
          <Cmd text="supabase db push --remote" />
        </li>
        <li>
          Make <code>USER_EMAIL</code> from <code>.env</code> the owner, the only account that can open the cockpit:
          <Cmd text="uv run jobhunter db set-owner" />
        </li>
        <li>
          Auth → URL Configuration: add this site's address ({typeof window !== "undefined" ? window.location.origin : ""}) to the redirect URLs so magic links and Google sign-in come back here.
        </li>
        <li>
          Optional, for "Continue with Google": create a Google OAuth client (Web application) with this site as an authorized origin and the
          callback from Auth → Providers → Google as its redirect URI, then paste its client ID and secret into that provider page.
        </li>
      </ol>
    </details>
  );
}
