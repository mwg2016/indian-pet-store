/**
 * Rich-text editor for product descriptions (TipTap, MIT). Toolbar: block type, bold, italic, underline,
 * text colour, alignment, link, picture, YouTube video, table, bulleted and numbered lists, indent,
 * clear formatting and an HTML view. Emits HTML; the Worker cleans it again before it is stored
 * (src/shared/richText.ts), and the storefront shows it with the same rules.
 *
 * Loaded lazily by the product editor, so the editor's code is only fetched when a product is opened.
 */
import { Color, TextStyle } from "@tiptap/extension-text-style";
import Image from "@tiptap/extension-image";
import { TableKit } from "@tiptap/extension-table";
import TextAlign from "@tiptap/extension-text-align";
import Youtube from "@tiptap/extension-youtube";
import { type Editor, EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { plainToRichText, sanitizeRichText } from "../../../../shared/richText";
import { describeError } from "../_ops/common";
import { compressImage } from "./imageCompress";

interface Props {
  id?: string;
  label: string;
  value: string;
  onChange: (html: string) => void;
  editable?: boolean;
  /**
   * A picture chosen from the computer (already compressed). Returns the address to show it at until the
   * page is saved: the page keeps the file and uploads it on Save, so nothing is uploaded before that.
   */
  onPicture?: (file: Blob) => string;
}

const COLOURS: Array<[string, string]> = [
  ["Black", "#1b1f1d"],
  ["Grey", "#5c645f"],
  ["Green", "#1f4d3a"],
  ["Light green", "#2c7a4b"],
  ["Rust", "#a33a25"],
  ["Orange", "#c2410c"],
  ["Gold", "#a16207"],
  ["Blue", "#1d4ed8"],
  ["Purple", "#6d28d9"],
  ["Pink", "#be185d"],
];
const ALIGNS = [
  ["left", "Align left"],
  ["center", "Align centre"],
  ["right", "Align right"],
  ["justify", "Justify"],
] as const;
type Align = (typeof ALIGNS)[number][0];

const BTN =
  "inline-flex h-9 min-w-9 flex-none items-center justify-center gap-0.5 rounded-[7px] border-0 bg-transparent px-1.5 text-ink-soft hover:bg-mist hover:text-ink disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent aria-pressed:bg-mist aria-pressed:text-ink aria-expanded:bg-mist";
const MENU_ITEM = "flex w-full items-center gap-2.5 rounded-[6px] border-0 bg-transparent px-2.5 py-2 text-left text-[14px] text-ink hover:bg-mist disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent";
const INPUT = "input w-full";
const SMALL_BTN = "btn-primary px-3 py-1.5 text-[14px]";

export default function RichTextEditor({ id, label, value, onChange, editable = true, onPicture }: Props) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const last = useRef(value);
  // The editor rewrites stored HTML in its own form (attribute order, wrapping). When an edit brings the
  // text back to that form, report the original value instead, so undoing a change leaves nothing to save.
  // Empty paragraphs at the very end don't count: the editor adds one after a closing table or picture
  // (undo doesn't take it away), and saving drops them anyway.
  const canon = useRef<{ html: string; original: string } | null>(null);
  const emit = (raw: string) => {
    const html = trimEmptyEnd(raw);
    const out = canon.current && html === trimEmptyEnd(canon.current.html) ? canon.current.original : html;
    last.current = out;
    onChangeRef.current(out);
  };
  const [source, setSource] = useState<string | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3, 4, 5, 6] },
        code: false,
        codeBlock: false,
        link: { openOnClick: false, autolink: true, defaultProtocol: "https", HTMLAttributes: { rel: "noopener noreferrer nofollow", target: null } },
      }),
      TextStyle,
      Color,
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      Image.configure({ allowBase64: false }),
      Youtube.configure({ nocookie: true, width: 640, height: 360, modestBranding: true }),
      TableKit.configure({ table: { resizable: false } }),
    ],
    content: plainToRichText(value),
    editable,
    editorProps: {
      attributes: { ...(id ? { id } : {}), class: "rich-text min-h-[220px] px-4 py-3 text-[15px] text-ink outline-none", role: "textbox", "aria-multiline": "true", "aria-label": label },
    },
    onCreate: ({ editor: e }) => {
      canon.current = { html: e.isEmpty ? "" : e.getHTML(), original: last.current };
    },
    onUpdate: ({ editor: e }) => emit(e.isEmpty ? "" : e.getHTML()),
  });

  // The form was reset from outside (saved, reloaded): show what is stored now.
  useEffect(() => {
    if (!editor || value === last.current) return;
    last.current = value;
    editor.commands.setContent(plainToRichText(value), { emitUpdate: false });
    canon.current = { html: editor.isEmpty ? "" : editor.getHTML(), original: value };
  }, [editor, value]);
  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  const s = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            block: ([1, 2, 3, 4, 5, 6] as const).map((l) => (e.isActive("heading", { level: l }) ? `h${l}` : null)).find(Boolean) ?? (e.isActive("blockquote") ? "quote" : "p"),
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            underline: e.isActive("underline"),
            color: (e.getAttributes("textStyle").color as string | undefined) ?? null,
            align: (ALIGNS.map((a) => a[0]).find((a) => a !== "left" && e.isActive({ textAlign: a })) ?? "left") as Align,
            link: e.isActive("link"),
            empty: e.state.selection.empty,
            bullet: e.isActive("bulletList"),
            ordered: e.isActive("orderedList"),
            table: e.isActive("table"),
            indent: e.can().sinkListItem("listItem"),
            outdent: e.can().liftListItem("listItem"),
          }
        : null,
  });

  if (!editor || !s) return <div className="h-[280px] rounded-[10px] border border-edge bg-white" aria-busy="true" />;
  const off = !editable || source !== null;
  const chain = () => editor.chain().focus();

  const setBlock = (v: string) => {
    let c = chain();
    if (s.block === "quote" && v !== "quote") c = c.toggleBlockquote();
    if (v === "p") c = c.setParagraph();
    else if (v === "quote") c = c.setParagraph().toggleBlockquote();
    else c = c.setHeading({ level: Number(v[1]) as 1 | 2 | 3 | 4 | 5 | 6 });
    c.run();
  };
  const toggleSource = () => {
    if (source === null) {
      setSource(prettyHtml(editor.isEmpty ? "" : editor.getHTML()));
    } else {
      // Pictures not uploaded yet live at blob: addresses, which the cleaner would drop: keep them aside.
      const local: string[] = [];
      const masked = source.replace(/blob:[^"'\s<>]+/g, (m) => (m.startsWith(`blob:${window.location.origin}/`) ? `/media/__local/${local.push(m) - 1}` : m));
      editor.commands.setContent(sanitizeRichText(masked).replace(/\/media\/__local\/(\d+)/g, (_, i) => local[Number(i)] ?? ""), { emitUpdate: true });
      setSource(null);
    }
  };

  return (
    <div className="rounded-[10px] border border-edge bg-white focus-within:border-ink-soft">
      <div role="toolbar" aria-label={`${label} formatting`} className="flex flex-wrap items-center gap-0.5 rounded-t-[10px] border-b border-line bg-white px-2 py-1.5">
        <select aria-label="Text style" className="h-9 rounded-[7px] border-0 bg-transparent pr-7 pl-2 text-[15px] text-ink hover:bg-mist disabled:opacity-35" value={s.block} disabled={off} onChange={(e) => setBlock(e.target.value)}>
          <option value="p">Paragraph</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="h4">Heading 4</option>
          <option value="h5">Heading 5</option>
          <option value="h6">Heading 6</option>
          <option value="quote">Quote</option>
        </select>
        <Divider />
        <Toggle label="Bold (Ctrl+B)" on={s.bold} disabled={off} onClick={() => chain().toggleBold().run()} icon={I.bold} />
        <Toggle label="Italic (Ctrl+I)" on={s.italic} disabled={off} onClick={() => chain().toggleItalic().run()} icon={I.italic} />
        <Toggle label="Underline (Ctrl+U)" on={s.underline} disabled={off} onClick={() => chain().toggleUnderline().run()} icon={I.underline} />
        <Pop label="Text colour" disabled={off} chevron icon={<span className="flex flex-col items-center leading-none">{I.letter}<span className="mt-[1px] h-[3px] w-[14px] rounded-full" style={{ background: s.color ?? "currentColor" }} /></span>}>
          {(close) => (
            <div className="w-[196px]">
              <div className="grid grid-cols-5 gap-1.5">
                {COLOURS.map(([name, hex]) => (
                  <button key={hex} type="button" aria-label={name} title={name} aria-pressed={s.color?.toLowerCase() === hex} onClick={() => (chain().setColor(hex).run(), close())} className="h-8 w-8 rounded-full border-2 border-white outline outline-1 outline-line aria-pressed:outline-2 aria-pressed:outline-ink" style={{ background: hex }} />
                ))}
              </div>
              <button type="button" className={`${MENU_ITEM} mt-2`} onClick={() => (chain().unsetColor().run(), close())}>
                Default colour
              </button>
            </div>
          )}
        </Pop>
        <Divider />
        <Pop label="Alignment" disabled={off} chevron icon={I[`align_${s.align}`]}>
          {(close) => (
            <div role="menu" className="w-[180px]">
              {ALIGNS.map(([a, name]) => (
                <button key={a} type="button" role="menuitemradio" aria-checked={s.align === a} className={`${MENU_ITEM} aria-checked:font-semibold`} onClick={() => (a === "left" ? chain().unsetTextAlign().run() : chain().setTextAlign(a).run(), close())}>
                  {I[`align_${a}`]} {name}
                </button>
              ))}
            </div>
          )}
        </Pop>
        <Divider />
        <Pop label="Link" disabled={off || (s.empty && !s.link)} on={s.link} icon={I.link} title={s.empty && !s.link ? "Select some text to add a link" : "Link"}>
          {(close) => <LinkForm editor={editor} close={close} />}
        </Pop>
        <Pop label="Picture" disabled={off} icon={I.image}>
          {(close) => <ImageForm editor={editor} close={close} onPicture={onPicture} />}
        </Pop>
        <Pop label="YouTube video" disabled={off} icon={I.video}>
          {(close) => <VideoForm editor={editor} close={close} />}
        </Pop>
        <Pop label="Table" disabled={off} chevron on={s.table} icon={I.table} align="right">
          {(close) => <TableMenu editor={editor} close={close} inTable={s.table} />}
        </Pop>
        <Divider />
        <Toggle label="Bulleted list" on={s.bullet} disabled={off} onClick={() => chain().toggleBulletList().run()} icon={I.bullets} />
        <Toggle label="Numbered list" on={s.ordered} disabled={off} onClick={() => chain().toggleOrderedList().run()} icon={I.numbers} />
        <Toggle label="Decrease indent" disabled={off || !s.outdent} onClick={() => chain().liftListItem("listItem").run()} icon={I.outdent} />
        <Toggle label="Increase indent" disabled={off || !s.indent} onClick={() => chain().sinkListItem("listItem").run()} icon={I.indent} />
        <Divider />
        <Toggle label="Clear formatting" disabled={off} onClick={() => chain().unsetAllMarks().clearNodes().unsetTextAlign().run()} icon={I.clear} />
        <span className="flex-1" />
        <Toggle label={source === null ? "Show HTML" : "Back to the editor"} on={source !== null} disabled={!editable} onClick={toggleSource} icon={I.code} />
      </div>
      {source !== null ? (
        <textarea
          aria-label={`${label} HTML`}
          spellCheck={false}
          className="block min-h-[280px] w-full resize-y rounded-b-[10px] border-0 bg-white px-4 py-3 font-mono text-[13px] leading-relaxed text-ink outline-none"
          value={source}
          onChange={(e) => {
            setSource(e.target.value);
            emit(canon.current && e.target.value === prettyHtml(canon.current.html) ? canon.current.html : e.target.value);
          }}
        />
      ) : (
        <EditorContent editor={editor} />
      )}
    </div>
  );
}

/** Drops empty paragraphs at the end of the HTML. */
function trimEmptyEnd(html: string): string {
  return html.replace(/(?:\s*<p>(?:\s|<br\s*\/?>)*<\/p>)+\s*$/, "");
}

/** One block element per line, so the HTML view is readable. */
function prettyHtml(html: string): string {
  return html.replace(/(<\/(?:p|h[2-4]|ul|ol|table|tr|blockquote|div)>|<(?:ul|ol|table|tbody|tr)>)/g, "$1\n").replace(/\n+/g, "\n").trim();
}

function Divider() {
  return <span aria-hidden="true" className="mx-1 h-6 w-px flex-none bg-line" />;
}

function Toggle({ label, icon, on, disabled, onClick }: { label: string; icon: ReactNode; on?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={BTN} aria-label={label} title={label} aria-pressed={on === undefined ? undefined : on} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {icon}
    </button>
  );
}

/** A toolbar button that opens a small panel (colours, link form, table menu…). Esc or a click outside closes it. */
function Pop({ label, title, icon, chevron, on, disabled, align = "left", children }: { label: string; title?: string; icon: ReactNode; chevron?: boolean; on?: boolean; disabled?: boolean; align?: "left" | "right"; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panelId = useId();
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      box.current?.querySelector("button")?.focus();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  return (
    <div ref={box} className="relative flex-none">
      <button type="button" className={BTN} aria-label={label} title={title ?? label} aria-haspopup="true" aria-expanded={open} aria-controls={open ? panelId : undefined} aria-pressed={on === undefined ? undefined : on} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen((o) => !o)}>
        {icon}
        {chevron && I.chevron}
      </button>
      {open && (
        <div id={panelId} className={`absolute top-full z-40 mt-1.5 rounded-[10px] border border-line bg-white p-2.5 shadow-[0_8px_24px_rgba(27,31,29,0.14)] ${align === "right" ? "right-0" : "left-0"}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function LinkForm({ editor, close }: { editor: Editor; close: () => void }) {
  const cur = editor.getAttributes("link") as { href?: string; target?: string | null };
  const [href, setHref] = useState(cur.href ?? "");
  const [blank, setBlank] = useState(cur.target === "_blank");
  const [err, setErr] = useState<string | null>(null);
  const hrefId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const raw = href.trim();
    if (!raw) return setErr("Enter a link address");
    if (/^(?:javascript|data|vbscript):/i.test(raw)) return setErr("Use a web address, email or phone link");
    const url = /^(?:https?:\/\/|mailto:|tel:|\/|#)/i.test(raw) ? raw : `https://${raw}`;
    editor.chain().focus().extendMarkRange("link").setLink({ href: url, target: blank ? "_blank" : null }).run();
    close();
  };
  return (
    <form className="flex w-[290px] flex-col gap-2.5" onSubmit={submit}>
      <div>
        <label htmlFor={hrefId} className="label">Link address</label>
        <input id={hrefId} className={INPUT} autoFocus value={href} placeholder="https://… or /c/food" onChange={(e) => (setHref(e.target.value), setErr(null))} />
        {err && <p className="mt-1 mb-0 text-sm font-semibold text-red-700">{err}</p>}
      </div>
      <label className="flex items-center gap-2 text-[14px] text-ink">
        <input type="checkbox" checked={blank} onChange={(e) => setBlank(e.target.checked)} /> Open in a new tab
      </label>
      <div className="flex gap-2">
        <button type="submit" className={SMALL_BTN}>Apply</button>
        {cur.href && (
          <button type="button" className="btn-secondary px-3 py-1.5 text-[14px]" onClick={() => (editor.chain().focus().extendMarkRange("link").unsetLink().run(), close())}>
            Remove link
          </button>
        )}
      </div>
    </form>
  );
}

function ImageForm({ editor, close, onPicture }: { editor: Editor; close: () => void; onPicture?: (file: Blob) => string }) {
  const [url, setUrl] = useState("");
  const [alt, setAlt] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const urlId = useId();
  const altId = useId();
  const fileId = useId();
  const insert = (src: string) => {
    editor.chain().focus().setImage({ src, alt: alt.trim() || undefined }).run();
    close();
  };
  const upload = async (files: FileList | null) => {
    const f = files?.[0];
    if (!f || !onPicture) return;
    setErr(null);
    try {
      setBusy("Preparing…");
      insert(onPicture(await compressImage(f)));
    } catch (e) {
      setErr(describeError(e));
    } finally {
      setBusy(null);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const src = url.trim();
    if (!/^https:\/\//i.test(src)) return setErr("Use an https:// picture link");
    insert(src);
  };
  return (
    <form className="flex w-[300px] flex-col gap-2.5" onSubmit={submit}>
      <div>
        <label htmlFor={altId} className="label">Describe the picture</label>
        <input id={altId} className={INPUT} autoFocus value={alt} maxLength={200} placeholder="For people who can’t see it" onChange={(e) => setAlt(e.target.value)} />
      </div>
      {onPicture && (
        <div>
          <input id={fileId} type="file" accept="image/jpeg,image/png,image/webp,image/avif" className="sr-only" disabled={!!busy} onChange={(e) => upload(e.target.files)} />
          <label htmlFor={fileId} className={`btn-secondary inline-flex cursor-pointer px-3 py-1.5 text-[14px] ${busy ? "pointer-events-none opacity-60" : ""}`}>
            {busy ?? "Choose from computer"}
          </label>
          <p className="mt-1 mb-0 text-sm text-muted">Uploaded when you save the product.</p>
        </div>
      )}
      <div>
        <label htmlFor={urlId} className="label">Or a picture link</label>
        <input id={urlId} className={INPUT} value={url} placeholder="https://…" onChange={(e) => (setUrl(e.target.value), setErr(null))} />
      </div>
      {err && <p className="m-0 text-sm font-semibold text-red-700">{err}</p>}
      <div>
        <button type="submit" className={SMALL_BTN} disabled={!!busy || !url.trim()}>Insert link</button>
      </div>
    </form>
  );
}

function VideoForm({ editor, close }: { editor: Editor; close: () => void }) {
  const [url, setUrl] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const urlId = useId();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const ok = /^https:\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(url.trim()) && editor.chain().focus().setYoutubeVideo({ src: url.trim() }).run();
    if (!ok) return setErr("Paste a YouTube video link");
    close();
  };
  return (
    <form className="flex w-[300px] flex-col gap-2.5" onSubmit={submit}>
      <div>
        <label htmlFor={urlId} className="label">YouTube link</label>
        <input id={urlId} className={INPUT} autoFocus value={url} placeholder="https://www.youtube.com/watch?v=…" onChange={(e) => (setUrl(e.target.value), setErr(null))} />
        {err && <p className="mt-1 mb-0 text-sm font-semibold text-red-700">{err}</p>}
      </div>
      <p className="m-0 text-sm text-muted">Plays from YouTube in privacy-enhanced mode.</p>
      <div>
        <button type="submit" className={SMALL_BTN}>Insert video</button>
      </div>
    </form>
  );
}

function TableMenu({ editor, close, inTable }: { editor: Editor; close: () => void; inTable: boolean }) {
  const item = (label: string, run: () => boolean, needsTable = true) => (
    <button type="button" role="menuitem" className={MENU_ITEM} disabled={needsTable && !inTable} onClick={() => (run(), close())}>
      {label}
    </button>
  );
  const c = () => editor.chain().focus();
  return (
    <div role="menu" className="w-[210px]">
      {item("Insert table", () => c().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run(), false)}
      <hr className="my-1 border-line" />
      {item("Add row above", () => c().addRowBefore().run())}
      {item("Add row below", () => c().addRowAfter().run())}
      {item("Add column left", () => c().addColumnBefore().run())}
      {item("Add column right", () => c().addColumnAfter().run())}
      {item("Header row on/off", () => c().toggleHeaderRow().run())}
      <hr className="my-1 border-line" />
      {item("Delete row", () => c().deleteRow().run())}
      {item("Delete column", () => c().deleteColumn().run())}
      {item("Delete table", () => c().deleteTable().run())}
    </div>
  );
}

const svg = (d: ReactNode) => (
  <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
    {d}
  </svg>
);
const I: Record<string, ReactNode> = {
  bold: svg(<path d="M6 4h5a3 3 0 0 1 0 6H6zM6 10h6a3 3 0 0 1 0 6H6z" strokeWidth="2.1" />),
  italic: svg(<path d="M12 4H8.5M11.5 16H8M11 4l-2 12" />),
  underline: svg(<path d="M6 4v5a4 4 0 0 0 8 0V4M5 17h10" />),
  letter: svg(<path d="M6 14 10 4l4 10M7.4 10.5h5.2" />),
  chevron: (
    <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
      <path d="m3 4.5 3 3 3-3" />
    </svg>
  ),
  align_left: svg(<path d="M4 5h12M4 8.5h8M4 12h12M4 15.5h8" />),
  align_center: svg(<path d="M4 5h12M6 8.5h8M4 12h12M6 15.5h8" />),
  align_right: svg(<path d="M4 5h12M8 8.5h8M4 12h12M8 15.5h8" />),
  align_justify: svg(<path d="M4 5h12M4 8.5h12M4 12h12M4 15.5h12" />),
  link: svg(<path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.4-2.4a3 3 0 0 0-4.2-4.2l-.9.9M11.5 8.5a3 3 0 0 0-4.2 0l-2.4 2.4a3 3 0 0 0 4.2 4.2l.9-.9" />),
  image: svg(
    <>
      <rect x="3.5" y="4" width="13" height="12" rx="2" />
      <circle cx="8" cy="8.3" r="1.3" />
      <path d="m4 14.5 4-3.5 3 2.5 2-1.6 3.5 2.6" />
    </>,
  ),
  video: svg(
    <>
      <rect x="3" y="5" width="14" height="10" rx="2.5" />
      <path d="m8.5 8 3.5 2-3.5 2z" fill="currentColor" />
    </>,
  ),
  table: svg(
    <>
      <rect x="3.5" y="4" width="13" height="12" rx="1.5" />
      <path d="M3.5 8h13M3.5 12h13M10 4v12" />
    </>,
  ),
  bullets: svg(
    <>
      <path d="M8 5.5h8M8 10h8M8 14.5h8" />
      <circle cx="4.5" cy="5.5" r=".9" fill="currentColor" />
      <circle cx="4.5" cy="10" r=".9" fill="currentColor" />
      <circle cx="4.5" cy="14.5" r=".9" fill="currentColor" />
    </>,
  ),
  numbers: svg(<path d="M8.5 5.5h7.5M8.5 10h7.5M8.5 14.5h7.5M3.5 4.2l1-.7v3.3M3.4 9.3a.9.9 0 0 1 1.6.6c0 .7-1.6 1.6-1.6 1.6h1.7M3.4 13.4h1.5l-.8 1 .1 0a.8.8 0 1 1-.8 1.1" strokeWidth="1.3" />),
  outdent: svg(<path d="M9 5.5h7M9 10h7M4 14.5h12M4 5.5M6.5 7.5 4.3 10l2.2 2.5" />),
  indent: svg(<path d="M9 5.5h7M9 10h7M4 14.5h12M4 7.5 6.2 10 4 12.5" />),
  clear: svg(
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="m5.5 14.5 9-9" />
    </>,
  ),
  code: svg(<path d="m7 6-4 4 4 4M13 6l4 4-4 4M11 4.5 9 15.5" />),
};
