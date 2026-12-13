import {useState} from "react";

import {Alert, Input, Modal, Textarea} from "@/arkcase";
import type {ReviewRevision} from "./contract.ts";

function plainText(value: string): string {
  return value.normalize("NFC").replace(/\r\n?/gu, "\n").replace(/[^\P{Cc}\n]|\p{Cf}|\p{Cs}/gu, "").trim();
}

function escapeText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** No review object crosses this boundary. Preview and download use the same HTML string. */
export function guestHandout(heading: string, body: string): string | null {
  const title = escapeText(plainText(heading).replaceAll("\n", " "));
  const text = plainText(body);
  if (!title || !text || heading.length > 180 || body.length > 16_384) return null;
  const paragraphs = text.split(/\n{2,}/u).map(line => `<p>${escapeText(line)}</p>`).join("\n");
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>${title}</title>
<style>
body{margin:0;background:#fff;color:#162f42;font:17px/1.65 system-ui,sans-serif}
main{max-width:65ch;margin:auto;padding:clamp(20px,6vw,72px);overflow-wrap:anywhere}
h1{border-top:5px solid #0079a8;padding-top:.7em;font:700 clamp(26px,5vw,42px)/1.2 Georgia,serif;margin:0 0 .9em}
p{white-space:pre-wrap;margin:0 0 1em}
@media print{main{padding:0}h1{break-after:avoid}p{orphans:3;widows:3}}
</style></head><body><main><h1>${title}</h1>
${paragraphs}
</main></body></html>
`;
}

function downloadHandout(html: string): void {
  const url = URL.createObjectURL(new Blob([html], {type: "text/html;charset=utf-8"}));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "guest-handout.html";
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function GuestEdition({record, close}: {
  readonly record: ReviewRevision;
  readonly close: () => void;
}) {
  if (!record.frozen) {
    return <Modal title="Guest edition" icon="bi-file-earmark-text" size="sm" onClose={close}>
      <Alert variant="info" live="off">Publish a revision before preparing a guest handout.</Alert>
    </Modal>;
  }
  return <HandoutEditor key={record.requestId} close={close} />;
}

function HandoutEditor({close}: {readonly close: () => void}) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const html = guestHandout(title, body);
  return <Modal title="Guest edition" size="lg" icon="bi-file-earmark-text" onClose={close}
    subtitle="Create an offline handout. Nothing is shared or saved to the server."
    footerNote={html ? undefined : "Enter a title and handout text to download."}
    primaryAction={{label: "Download HTML", icon: "bi-download", disabled: !html, onClick: () => {if (html) downloadHandout(html);}}}>
    <div className="rs rs-read" style={{gap: 12}}>
      <p className="rs-muted">Write only what guests may see. The file includes only your text. Review titles, notes, links and attachments stay private.</p>
      <Input label="Guest title" autoComplete="off" value={title} onChange={event => setTitle(event.currentTarget.value.slice(0, 180))} />
      <Textarea label="Handout text" rows={5} value={body} onChange={event => setBody(event.currentTarget.value.slice(0, 16_384))} />
      <strong>Guest preview</strong>
      {html === null ? <p>Enter a title and handout text to preview the file.</p> :
        <iframe title="Guest handout preview" sandbox="" referrerPolicy="no-referrer" srcDoc={html}
          style={{width: "100%", height: "min(32vh, 360px)", border: "1px solid var(--border-color, #aabbc8)"}} />}
      <Alert variant="neutral" live="off" density="compact">For controlled access, publish just this file as a separate private artifact. In Share, choose
        <strong> This version</strong> and <strong>View only</strong>. Set an expiry and revoke the link when review ends.
        Revoking a link cannot recall downloaded copies.</Alert>
    </div>
  </Modal>;
}
