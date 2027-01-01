import React, { useEffect, useRef, useState } from "react";
import { Bold, Italic, Underline, List, ListOrdered, Link2, Image, AlignCenter, AlignLeft, Code, Eye } from "lucide-react";

// allow-same-origin without allow-scripts: the page can edit the document,
// but scripts inside a template never run.
const SANDBOX = "allow-same-origin";

const BUTTONS = [
  ["bold", Bold, "Bold"],
  ["italic", Italic, "Italic"],
  ["underline", Underline, "Underline"],
  ["insertUnorderedList", List, "Bullet list"],
  ["insertOrderedList", ListOrdered, "Numbered list"],
  ["justifyLeft", AlignLeft, "Align left"],
  ["justifyCenter", AlignCenter, "Align centre"],
];

const isFullPage = (html) => /<html[\s>]/i.test(html);

export default function HtmlEditor({ value, onChange, variables }) {
  const frame = useRef(null);
  const source = useRef(null);
  const shown = useRef(null); // the HTML currently inside the frame
  const changed = useRef(onChange);
  const [asCode, setAsCode] = useState(false);
  changed.current = onChange;

  // Complete HTML pages lose their <head> in the visual editor.
  const codeOnly = isFullPage(value);
  const code = asCode || codeOnly;

  useEffect(() => {
    if (code) {
      shown.current = null;
      return;
    }
    const doc = frame.current?.contentDocument;
    if (!doc || shown.current === value) return;
    doc.open();
    doc.write(`<!DOCTYPE html><html><body style="margin:0;padding:16px;min-height:280px;font:15px/1.6 Arial,sans-serif;color:#1e293b">${value}</body></html>`);
    doc.close();
    doc.body.contentEditable = "true";
    doc.body.setAttribute("aria-label", "Message");
    shown.current = value;
    doc.body.addEventListener("input", () => {
      shown.current = doc.body.innerHTML;
      changed.current(shown.current);
    });
  }, [value, code]);

  const run = (command, argument) => {
    const doc = frame.current.contentDocument;
    doc.body.focus();
    doc.execCommand(command, false, argument);
    shown.current = doc.body.innerHTML;
    onChange(shown.current);
  };

  const askUrl = (command, question) => {
    const url = window.prompt(question, "https://");
    if (url && /^(https?:|mailto:|tel:)/i.test(url)) run(command, url);
  };

  const insert = (variable) => {
    const text = `{{${variable}}}`;
    if (!code) {
      run("insertText", text);
      return;
    }
    const at = source.current.selectionStart ?? value.length;
    onChange(value.slice(0, at) + text + value.slice(source.current.selectionEnd ?? at));
  };

  return (
    <div className="em-editor">
      <div className="em-toolbar">
        {!code && (
          <>
            {BUTTONS.map(([command, icon, label]) => (
              <button type="button" key={command} title={label} aria-label={label}
                onMouseDown={(e) => e.preventDefault()} onClick={() => run(command)}>
                {React.createElement(icon, { size: 16 })}
              </button>
            ))}
            <select aria-label="Text size" value="" onChange={(e) => run("formatBlock", e.target.value)}>
              <option value="" disabled>Text size</option>
              <option value="h1">Large heading</option>
              <option value="h2">Heading</option>
              <option value="p">Normal text</option>
            </select>
            <button type="button" title="Link" aria-label="Link" onMouseDown={(e) => e.preventDefault()}
              onClick={() => askUrl("createLink", "Select the text first, then enter the link address:")}>
              <Link2 size={16} />
            </button>
            <button type="button" title="Image" aria-label="Image" onMouseDown={(e) => e.preventDefault()}
              onClick={() => askUrl("insertImage", "Web address of the image:")}>
              <Image size={16} />
            </button>
          </>
        )}
        {variables.length > 0 && <select aria-label="Insert contact detail" value="" onChange={(e) => insert(e.target.value)}>
          <option value="" disabled>Insert contact detail</option>
          {variables.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>}
        {!codeOnly && (
          <button type="button" className="em-toolbar-end" onClick={() => setAsCode(!asCode)}>
            {code ? <><Eye size={16} /> Visual</> : <><Code size={16} /> HTML</>}
          </button>
        )}
      </div>
      {code
        ? <textarea ref={source} aria-label="Message HTML" spellCheck="false" value={value}
            onChange={(e) => onChange(e.target.value)} />
        : <iframe ref={frame} title="Message editor" sandbox={SANDBOX} />}
    </div>
  );
}
