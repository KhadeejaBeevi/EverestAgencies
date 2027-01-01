import React, { useState } from "react";
import { toast } from "react-toastify";
import { Blocks, Plus, Search, Star, Trash2 } from "lucide-react";
import { emailApi } from "./emailApi";
import { STARTER_TEMPLATES } from "./starterTemplates";
import HtmlEditor from "./HtmlEditor";
import BlockBuilder, { designHtml, newDesign } from "./BlockBuilder";
import SpamReport from "./SpamReport";

const COMMON_VARIABLES = ["name", "company", "email", "phone", "place"];

function TemplateCard({ template, onOpen, onDelete, onFavourite }) {
  return (
    <div className="em-template">
      <button type="button" className="em-template-open" onClick={onOpen}>
        <iframe title={`Preview of ${template.name}`} sandbox="" srcDoc={template.body} tabIndex={-1} />
        <strong>{template.name}</strong>
        <span>{template.subject}</span>
      </button>
      {onFavourite && (
        <button type="button" className="em-icon em-star" aria-pressed={!!template.favourite} aria-label={`Favourite ${template.name}`} onClick={onFavourite}>
          <Star size={16} fill={template.favourite ? "currentColor" : "none"} />
        </button>
      )}
      {onDelete && (
        <button type="button" className="em-icon" aria-label={`Delete ${template.name}`} onClick={onDelete}>
          <Trash2 size={16} />
        </button>
      )}
    </div>
  );
}

export default function Templates({ templates, reload }) {
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [onlyFavourites, setOnlyFavourites] = useState(false);

  const shown = templates.filter((t) =>
    (!onlyFavourites || t.favourite) && `${t.name} ${t.subject}`.toLowerCase().includes(search.toLowerCase()));

  const open = (template) => {
    let design = null;
    try {
      design = template.design ? JSON.parse(template.design) : null;
    } catch {
      // Not readable: open it in the normal editor.
    }
    setEditing({ ...template, design });
  };

  const favourite = async (template) => {
    try {
      await emailApi("template_favourite", { id: template.id });
      reload();
    } catch (error) {
      toast.error(error.message);
    }
  };

  const save = async () => {
    setBusy(true);
    try {
      await emailApi("template_save", { ...editing, design: editing.design ? JSON.stringify(editing.design) : "" });
      toast.success("Template saved.");
      setEditing(null);
      reload();
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (template) => {
    if (!window.confirm(`Delete the template "${template.name}"?`)) return;
    try {
      await emailApi("template_delete", { id: template.id });
      reload();
    } catch (error) {
      toast.error(error.message);
    }
  };

  if (editing) {
    return (
      <div className="em-panel">
        <h2>{editing.id ? "Edit template" : "New template"}</h2>
        <div className="em-grid">
          <label>Template name
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          </label>
          <label>Subject
            <input value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} />
          </label>
        </div>
        {editing.design
          ? <>
              <BlockBuilder design={editing.design}
                onChange={(design) => setEditing((old) => ({ ...old, design, body: designHtml(design) }))} />
              <button type="button" className="em-link" onClick={() =>
                window.confirm("Continue in the normal editor? Blocks can then no longer be dragged.") && setEditing({ ...editing, design: null })}>
                Continue in the normal editor
              </button>
            </>
          : <HtmlEditor value={editing.body} variables={COMMON_VARIABLES}
              onChange={(body) => setEditing((old) => ({ ...old, body }))} />}
        <SpamReport subject={editing.subject} body={editing.body} />
        <div className="em-actions">
          <button type="button" className="em-btn" onClick={() => setEditing(null)}>Cancel</button>
          <button type="button" className="em-btn em-primary" disabled={busy} onClick={save}>Save template</button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="em-panel">
        <div className="em-panel-head">
          <h2>Your templates</h2>
          <div className="em-actions em-tight">
            <button type="button" className="em-btn"
              onClick={() => setEditing({ name: "", subject: "", body: "<p>Dear {{name}},</p><p></p>", design: null })}>
              <Plus size={16} /> Simple template
            </button>
            <button type="button" className="em-btn em-primary" onClick={() => {
              const design = newDesign();
              setEditing({ name: "", subject: "", body: designHtml(design), design });
            }}>
              <Blocks size={16} /> Drag and drop template
            </button>
          </div>
        </div>
        {templates.length > 0 && (
          <div className="em-inline">
            <Search size={18} aria-hidden="true" />
            <input type="search" placeholder="Search templates" aria-label="Search templates" value={search} onChange={(e) => setSearch(e.target.value)} />
            <label className="em-check"><input type="checkbox" checked={onlyFavourites} onChange={(e) => setOnlyFavourites(e.target.checked)} /> Favourites only</label>
          </div>
        )}
        {templates.length === 0
          ? <p className="em-empty">No templates yet. Create one, or open a starter below and save it.</p>
          : <div className="em-templates">
              {shown.map((t) => (
                <TemplateCard key={t.id} template={t} onOpen={() => open(t)} onDelete={() => remove(t)} onFavourite={() => favourite(t)} />
              ))}
            </div>}
      </div>
      <div className="em-panel">
        <h2>Starters</h2>
        <div className="em-templates">
          {STARTER_TEMPLATES.map((t) => <TemplateCard key={t.name} template={t} onOpen={() => open(t)} />)}
        </div>
      </div>
    </>
  );
}
