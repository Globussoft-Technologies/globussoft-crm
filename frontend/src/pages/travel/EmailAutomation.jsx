import { forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, ChevronDown, ChevronUp, Code2, Eye, Italic, Mail, Maximize2, Minimize2, Pause, Pencil, Play, Plus, RefreshCw, Save, Send, SlidersHorizontal, Sparkles, Trash2, Underline, X } from "lucide-react";
import { fetchApi } from "../../utils/api";
import { useNotify } from "../../utils/notify";
import { useActiveSubBrand } from "../../utils/subBrand";
import Pagination from "../../components/ui/Pagination";
import "../../styles/travel-email-automation.css";

const EMPTY = { name: "", eventKey: "", subBrand: "all", subject: "", body: "", isActive: false };
const templateContent = template => ({
  name: template?.name || "",
  eventKey: template?.eventKey || "",
  subBrand: template?.subBrand || "all",
  subject: template?.subject || "",
  body: template?.body || "",
});
function availableTravelEvents(catalog, templates, subBrand) {
  const selectedScope = subBrand || "all";
  return catalog.essential.concat(catalog.optional).filter(item =>
    !templates.some(template =>
      template.eventKey === item.value && (template.subBrand || "all") === selectedScope,
    ),
  );
}
function standaloneEmailDocument(body) {
  const source = String(body || "");
  if (/<html\b/i.test(source)) return source;
  return `<html>${/<body\b/i.test(source) ? source : `<body>${source}</body>`}</html>`;
}
function editableEmailDocument(body, eventTemplate) {
  const source = String(body || "");
  if (/<html\b/i.test(source)) return source;
  if (/<(?:div|p|table|section|article|header|main|footer|h[1-6]|ul|ol)\b/i.test(source)) return standaloneEmailDocument(source);
  return /<html\b/i.test(String(eventTemplate || ""))
    ? updateVisualEmailContent(eventTemplate, source)
    : standaloneEmailDocument(source);
}
const HISTORY_PAGE_SIZE = 15;

function formatHtmlDocument(source) {
  const input = String(source || "").replace(/>\s*</g, "><").trim();
  if (!input) return "";
  const tokens = input.match(/<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<[^>]+>|[^<]+/gi) || [input];
  const lines = [];
  let indent = 0;
  tokens.forEach(token => {
    const value = token.trim();
    if (!value) return;
    const closing = /^<\//.test(value);
    const opening = /^<(?!!|\/|\?)[^>]+>$/.test(value) && !/\/\s*>$/.test(value);
    if (closing) indent = Math.max(0, indent - 1);
    lines.push(`${"  ".repeat(indent)}${value}`);
    if (opening && !/^<(html|head|body|meta|link|img|br|hr|input|source|area|base|col|embed|param|track|wbr)\b/i.test(value)) indent += 1;
  });
  return lines.join("\n");
}

const HtmlCodeEditor = forwardRef(function HtmlCodeEditor({ value, onChange, height, onSelection }, ref) {
  const editorRef = useRef(null);
  const gutterRef = useRef(null);
  const fullscreenViewRef = useRef(null);
  const [wordWrap, setWordWrap] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const lineCount = Math.max(1, String(value || "").split("\n").length);

  const setEditorFullscreen = useCallback(nextFullscreen => {
    const editor = editorRef.current;
    if (editor) {
      fullscreenViewRef.current = {
        selectionStart: editor.selectionStart,
        selectionEnd: editor.selectionEnd,
        scrollTop: editor.scrollTop,
        scrollLeft: editor.scrollLeft,
      };
    }
    setFullscreen(nextFullscreen);
  }, []);

  useEffect(() => {
    if (!fullscreen) return undefined;
    const handleEscape = event => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setEditorFullscreen(false);
    };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [fullscreen, setEditorFullscreen]);

  useLayoutEffect(() => {
    const editor = editorRef.current;
    const view = fullscreenViewRef.current;
    if (!editor || !view) return;
    editor.setSelectionRange(view.selectionStart, view.selectionEnd);
    editor.scrollTop = view.scrollTop;
    editor.scrollLeft = view.scrollLeft;
    fullscreenViewRef.current = null;
  }, [fullscreen]);

  useEffect(() => {
    if (editorRef.current) editorRef.current.scrollLeft = 0;
  }, [wordWrap]);

  useImperativeHandle(ref, () => ({
    focus: () => editorRef.current?.focus(),
    get value() { return String(value || ""); },
    get selectionStart() { return getCaretOffset(editorRef.current); },
    get selectionEnd() { return getCaretOffset(editorRef.current); },
    setSelectionRange: position => setCaretOffset(editorRef.current, position),
    get scrollHeight() { return editorRef.current?.scrollHeight || height || 360; },
  }), [height, value]);

  const handleInput = event => onChange(event.currentTarget.value || "");
  const handleScroll = event => {
    if (gutterRef.current) gutterRef.current.scrollTop = event.currentTarget.scrollTop;
  };
  const handleKeyDown = event => {
    if (event.key === "Tab") {
      event.preventDefault();
      const start = event.currentTarget.selectionStart;
      const end = event.currentTarget.selectionEnd;
      event.currentTarget.setRangeText("  ", start, end, "end");
      onChange(event.currentTarget.value);
    }
  };
  const format = () => onChange(formatHtmlDocument(value));

  return <div className={`travel-code-editor${fullscreen ? " is-fullscreen" : ""}`}>
    <div className="travel-code-editor-toolbar">
      <span className="travel-code-editor-title"><Code2 size={15} /> HTML</span>
      <div className="travel-code-editor-actions">
        <button type="button" className="btn-secondary" onClick={format} title="Format HTML"><AlignJustify size={14} /> Format HTML</button>
        <button type="button" className={`btn-secondary${wordWrap ? " active" : ""}`} onClick={() => setWordWrap(current => !current)} aria-pressed={wordWrap} title="Toggle word wrap"><AlignJustify size={14} /> Word wrap</button>
        <button type="button" className="btn-secondary travel-code-icon-button" onClick={() => setEditorFullscreen(!fullscreen)} aria-label={fullscreen ? "Minimize fullscreen" : "Expand fullscreen"} title={fullscreen ? "Minimize fullscreen" : "Expand fullscreen"} aria-pressed={fullscreen}>{fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>
      </div>
    </div>
    <div className={`travel-code-editor-body${wordWrap ? " word-wrap" : ""}`} style={{ height: fullscreen ? undefined : height }}>
      <div ref={gutterRef} className="travel-code-editor-gutter" aria-hidden="true">{Array.from({ length: lineCount }, (_, index) => <span key={index}>{index + 1}</span>)}</div>
      <textarea ref={editorRef} className="travel-code-editor-input" role="textbox" aria-label="HTML email message" aria-multiline="true" spellCheck={false} value={value || ""} onChange={handleInput} onScroll={handleScroll} onKeyDown={handleKeyDown} onFocus={onSelection} onKeyUp={onSelection} onMouseUp={onSelection} onSelect={onSelection} />
    </div>
  </div>;
});

function getCaretOffset(element) {
  if (!element) return 0;
  if (typeof element.selectionStart === "number") return element.selectionStart;
  const selection = window.getSelection();
  if (!selection?.rangeCount || !element.contains(selection.anchorNode)) return String(element.textContent || "").length;
  const range = document.createRange();
  range.selectNodeContents(element);
  range.setEnd(selection.anchorNode, selection.anchorOffset);
  return range.toString().length;
}

function setCaretOffset(element, offset) {
  if (!element) return;
  if (typeof element.setSelectionRange === "function") {
    element.focus(); element.setSelectionRange(offset, offset); return;
  }
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let node; let remaining = Math.max(0, offset);
  while ((node = walker.nextNode())) {
    if (remaining <= node.nodeValue.length) {
      const range = document.createRange(); range.setStart(node, remaining); range.collapse(true);
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(range); return;
    }
    remaining -= node.nodeValue.length;
  }
  element.focus();
}
// Keep the cancellation automation available to the backend, but hide its
// template card from the operator-facing list for now.
const HIDDEN_TEMPLATE_EVENT_KEYS = new Set(["trip.cancelled"]);
const brandLabel = value => value === "all" ? "All subbrands" : ({ tmc: "TMC", rfu: "RFU", travelstall: "Travel Stall", visasure: "Visa Sure" }[value] || value);
const fields = [
  { label: "Meeting Recipient Name", key: "name" },
  { label: "Meeting Institution", key: "institution" },
  { label: "Meeting Date", key: "date" },
  { label: "Meeting Time", key: "time" },
  { label: "Meeting Timezone", key: "timezone" },
  { label: "Meeting Duration", key: "duration" },
  { label: "Meeting Link", key: "meeting_url" },
  { label: "Recipient Name", key: "recipient.name" },
  { label: "Recipient Email", key: "recipient.email" },
  { label: "First Name", key: "contact.first_name" },
  { label: "Parent Name", key: "event.parentName" },
  { label: "Parent Email", key: "event.parentEmail" },
  { label: "Parent Phone", key: "event.parentPhone" },
  { label: "Student Name", key: "event.studentName" },
  { label: "Student School", key: "event.studentSchool" },
  { label: "Student Class", key: "event.studentClass" },
  { label: "Sender Name", key: "sender.name" },
  { label: "Tenant Name", key: "tenant.name" },
  { label: "Registration ID", key: "event.registrationId" },
  { label: "Registration Status", key: "event.registrationStatus" },
  { label: "Trip ID", key: "event.tripId" },
  { label: "Trip Name", key: "trip.name" },
  { label: "Trip Code", key: "trip.code" },
  { label: "Trip Destination", key: "trip.destination" },
  { label: "Trip Start Date", key: "trip.startDate" },
  { label: "Trip End Date", key: "trip.endDate" },
  { label: "Trip Status", key: "trip.status" },
  { label: "Payment Amount", key: "payment.amount" },
  { label: "Payment Link", key: "payment.link" },
  { label: "Review Link", key: "review.url" },
  { label: "Account Setup Link", key: "account.setupLink" },
  { label: "Account Sign-in Link", key: "account.signInLink" },
  { label: "Tenant Email", key: "tenant.email" },
  { label: "Sender Email", key: "sender.email" },
  { label: "Brand Logo URL", key: "branding.logoUrl" },
  { label: "Student Name (Contact)", key: "student.name" },
  { label: "Diagnostic Report Link", key: "diagnostic.reportUrl" },
  { label: "First Name", key: "first_name" },
  { label: "Site Visit Date & Time", key: "site_visit.date_time" },
  { label: "Site Visit Location", key: "site_visit.location" },
  { label: "Catalogue Name", key: "catalogue.name" },
  { label: "Booking Reference", key: "booking.reference" },
  { label: "Booking Status", key: "booking.status" },
  { label: "Trip Code (Booking)", key: "booking.tripCode" },
  { label: "Payment Amount (Transaction)", key: "payment.transactionAmount" },
  { label: "Payment Date", key: "payment.date" },
  { label: "Payment Reference", key: "payment.reference" },
  { label: "Payment Balance", key: "payment.balance" },
  { label: "Payment Due Date", key: "payment.dueDate" },
  { label: "Refund Amount", key: "refund.amount" },
  { label: "Refund Reference", key: "refund.reference" },
  { label: "Refund Date", key: "refund.date" },
  { label: "Refund Method", key: "refund.method" },
  { label: "Cancellation Reason", key: "trip.cancellationReason" },
];
function Field({ label, children }) { return <label style={{ display: "grid", gap: 6, fontSize: ".78rem", fontWeight: 700 }}>{label}{children}</label>; }

function aiDraftToHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replace(/\r?\n/g, "<br />");
}

// Older visual-editor saves can leave a copy of the signature table and
// contact block immediately after the email card. Compare both the text and
// destinations so a distinct footer or unsubscribe link stays visible.
function removeRepeatedPreviewSignature(doc) {
  const compact = value => value.replace(/\s+/g, '').toLowerCase();
  const assets = node => [node, ...(node.querySelectorAll?.('a[href],img[src]') || [])]
    .map(el => el.getAttribute?.('href') || el.getAttribute?.('src')).filter(Boolean);
  for (const card of doc.querySelectorAll('table, div')) {
    if (!card.isConnected || !card.querySelector('table') || !card.nextElementSibling) continue;
    const inside = compact(card.textContent);
    const destinations = new Set(assets(card));
    const trailing = [];
    let repeated = '';
    for (let node = card.nextSibling; node; node = node.nextSibling) {
      if (assets(node).some(url => !destinations.has(url))) break;
      repeated += compact(node.textContent || '');
      if (!inside.includes(repeated)) break;
      trailing.push(node);
      if (repeated.length >= 20 && trailing.some(el => el.matches?.('table') || el.querySelector?.('img,table')) &&
          inside.endsWith(repeated)) {
        trailing.forEach(el => el.remove());
        break;
      }
    }
  }
}

function visualEmailContent(html, sampleLogoUrl = "") {
  const source = String(html || "");
  const doc = new DOMParser().parseFromString(source, "text/html");
  const content = (editableMessageCell(doc) || doc.body).innerHTML;
  if (!sampleLogoUrl) return content;
  const container = document.createElement("div");
  container.innerHTML = content;
  container.querySelectorAll("img[src]").forEach(img => {
    if (img.getAttribute("src") === "{{branding.logoUrl}}") img.setAttribute("src", sampleLogoUrl);
  });
  return container.innerHTML;
}

function restoreVisualLogoMergeField(content, sampleLogoUrl) {
  if (!sampleLogoUrl) return content;
  const container = document.createElement("div");
  container.innerHTML = content;
  container.querySelectorAll("img[src]").forEach(img => {
    if (img.getAttribute("src") === sampleLogoUrl) img.setAttribute("src", "{{branding.logoUrl}}");
  });
  return container.innerHTML;
}

function visualEmailBodyStyle(html) {
  const source = String(html || "");
  const body = /<body\b/i.test(source) ? new DOMParser().parseFromString(source, "text/html").body : null;
  const css = body?.querySelector("[data-editor-message='true']")?.style || body?.style;
  return {
    fontSize: css?.fontSize || "16px",
    fontFamily: css?.fontFamily || "Times New Roman, serif",
    lineHeight: css?.lineHeight || "normal",
    color: css?.color || "#000000",
    backgroundColor: css?.backgroundColor || "#ffffff",
    padding: css?.padding || "8px",
  };
}

function editableMessageCell(doc) {
  return doc.querySelector('td[data-editor-message="true"]') ||
    Array.from(doc.querySelectorAll("td")).find(cell => cell.style.fontSize === "16px" && cell.style.lineHeight === "1.7");
}

function updateVisualEmailContent(html, content) {
  const source = String(html || "");
  if (!/<html\b/i.test(source)) return content;
  const doc = new DOMParser().parseFromString(source, "text/html");
  const target = editableMessageCell(doc) || Array.from(doc.querySelectorAll("td")).find(cell =>
    Array.from(cell.childNodes).some(node => node.nodeType === 3 && /{{\s*recipient\.name\s*}}/.test(node.textContent)));
  if (!target) return source.replace(/(<body\b[^>]*>)[\s\S]*?(<\/body>)/i, (_match, open, close) => open + content + close);
  target.innerHTML = content;
  return doc.documentElement.outerHTML;
}

function HtmlTravelTemplateEditor({ draft, savedTemplate, setDraft, catalog, existingTemplates, onSave, onClear, onDiscard, onClose }) {
  const notify = useNotify();
  const visualRef = useRef(null);
  const renderedVisualElementRef = useRef(null);
  const renderedVisualSourceRef = useRef(null);
  const htmlRef = useRef(null);
  const subjectRef = useRef(null);
  const personalizationRef = useRef(null);
  const selectionRef = useRef({ target: "visual", range: null, start: 0, end: 0 });
  const [generating, setGenerating] = useState(false);
  const [fieldQuery, setFieldQuery] = useState("");
  const [editorHeight, setEditorHeight] = useState(360);
  const [mode, setMode] = useState("visual");
  const [customHtmlLayout, setCustomHtmlLayout] = useState(false);
  const [previewMode, setPreviewMode] = useState("desktop");
  const [livePreview, setLivePreview] = useState({ subject: "", body: "" });
  const [visualContent, setVisualContent] = useState({ source: null, html: "", bodyStyle: visualEmailBodyStyle(""), sampleLogoUrl: "" });
  const [mobileTab, setMobileTab] = useState("editor");
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await fetchApi("/api/travel/email-automation/templates/preview-draft", {
          method: "POST",
          body: JSON.stringify({
            subject: draft.subject,
            body: customHtmlLayout ? standaloneEmailDocument(draft.body) : draft.body,
            eventKey: draft.eventKey,
            subBrand: draft.subBrand,
          }),
        });
        if (!cancelled) {
          const previewLogoUrl = String(result.sampleLogoUrl || "").trim();
          let previewBody = String(result.body || "");
          previewBody = previewLogoUrl
            ? previewBody
              .replaceAll("{{branding.logoUrl}}", previewLogoUrl)
              .replaceAll("Sample logoUrl", previewLogoUrl)
            : previewBody;
          if (/<(?:img|table)\b/i.test(previewBody)) {
            const doc = new DOMParser().parseFromString(previewBody, "text/html");
            removeRepeatedPreviewSignature(doc);
            const style = doc.createElement("style");
            style.textContent = "body{min-width:0!important;max-width:100%!important;overflow-wrap:anywhere}table,img{max-width:100%!important}table{box-sizing:border-box}img{height:auto}";
            doc.head.appendChild(style);
            const logos = Array.from(doc.images).filter(img => {
              const src = img.getAttribute("src");
              return !src || src === "Sample logoUrl" || src === "{{branding.logoUrl}}" || src === previewLogoUrl;
            });
            const showLogoText = () => {
              for (const img of logos) img.replaceWith(doc.createTextNode(img.alt));
            };
            if (!previewLogoUrl) showLogoText();
            else if (logos.length) {
              const logo = new Image();
              logo.onerror = () => {
                if (cancelled) return;
                showLogoText();
                setLivePreview({ ...result, body: doc.documentElement.outerHTML });
              };
              logo.src = previewLogoUrl;
            }
            previewBody = doc.documentElement.outerHTML;
          }
          setLivePreview({ ...result, body: previewBody });
          setVisualContent(current => current.source === draft.body
            ? current
            : { source: draft.body, html: visualEmailContent(result.templateBody, result.sampleLogoUrl), bodyStyle: visualEmailBodyStyle(result.templateBody), sampleLogoUrl: result.sampleLogoUrl || "" });
        }
      } catch (_error) {
        if (!cancelled) setLivePreview({ subject: "", body: "" });
      }
    }, 250);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [draft.subject, draft.body, draft.eventKey, draft.subBrand, customHtmlLayout]);
  const isEditing = Boolean(savedTemplate);
  const selectedScope = draft.subBrand || "all";
  const allEvents = catalog.essential.concat(catalog.optional);
  const availableEvents = isEditing ? allEvents : availableTravelEvents(catalog, existingTemplates, selectedScope);
  const essentialEvents = availableEvents.filter(item => catalog.essential.some(event => event.value === item.value));
  const optionalEvents = availableEvents.filter(item => catalog.optional.some(event => event.value === item.value));
  const initialEventKey = availableTravelEvents(catalog, existingTemplates, selectedScope)[0]?.value || "";
  const hasUnsavedContent = isEditing
    ? JSON.stringify(templateContent(draft)) !== JSON.stringify(templateContent(savedTemplate))
    : Boolean(draft.name?.trim() || draft.subject?.trim() || draft.body?.trim() || draft.subBrand !== "all" || draft.eventKey !== initialEventKey);
  const visibleFields = fields.filter(item => item.label.toLowerCase().includes(fieldQuery.trim().toLowerCase()) || item.key.toLowerCase().includes(fieldQuery.trim().toLowerCase()));
  useLayoutEffect(() => {
    const editor = visualRef.current;
    if (mode !== "visual" || !editor) return;
    if (renderedVisualElementRef.current === editor && renderedVisualSourceRef.current === visualContent.source) return;
    editor.innerHTML = visualContent.html;
    renderedVisualElementRef.current = editor;
    renderedVisualSourceRef.current = visualContent.source;
  }, [mode, visualContent.source, visualContent.html]);
  useLayoutEffect(() => {
    if (mode !== "visual") return;
    const editor = visualRef.current;
    if (editor) setEditorHeight(height => Math.max(height, editor.scrollHeight, 360));
  }, [draft.body, mode]);
  useEffect(() => {
    const closeOnOutsideClick = event => {
      if (personalizationRef.current && !personalizationRef.current.contains(event.target)) personalizationRef.current.open = false;
    };
    document.addEventListener("pointerdown", closeOnOutsideClick);
    return () => document.removeEventListener("pointerdown", closeOnOutsideClick);
  }, []);
  const updateBody = body => setDraft(current => ({ ...current, body }));
  const updateVisualBody = content => {
    const body = updateVisualEmailContent(draft.body, restoreVisualLogoMergeField(content, visualContent.sampleLogoUrl));
    renderedVisualElementRef.current = visualRef.current;
    renderedVisualSourceRef.current = body;
    setVisualContent(current => ({ ...current, source: body, html: content }));
    updateBody(body);
  };
  const rememberVisualSelection = () => {
    const selection = window.getSelection();
    if (selection?.rangeCount && visualRef.current?.contains(selection.anchorNode)) selectionRef.current = { target: "visual", range: selection.getRangeAt(0).cloneRange() };
  };
  const rememberTextSelection = target => {
    const element = target === "subject" ? subjectRef.current : htmlRef.current;
    if (element) selectionRef.current = { target, start: element.selectionStart ?? element.value.length, end: element.selectionEnd ?? element.value.length, range: null };
  };
  const insertField = key => {
    const token = `{{${key}}}`;
    const saved = selectionRef.current;
    if (saved.target === "subject") {
      const input = subjectRef.current; const start = saved.start ?? input.value.length; const end = saved.end ?? start;
      setDraft(current => ({ ...current, subject: `${current.subject.slice(0, start)}${token}${current.subject.slice(end)}` }));
      requestAnimationFrame(() => { input.focus(); input.setSelectionRange(start + token.length, start + token.length); rememberTextSelection("subject"); });
    } else if (saved.target === "html") {
      const area = htmlRef.current; const start = saved.start ?? area.value.length; const end = saved.end ?? start;
      updateBody(`${draft.body.slice(0, start)}${token}${draft.body.slice(end)}`);
      requestAnimationFrame(() => { area.focus(); area.setSelectionRange(start + token.length, start + token.length); rememberTextSelection("html"); });
    } else if (saved.range && visualRef.current) {
      const selection = window.getSelection(); selection.removeAllRanges(); selection.addRange(saved.range);
      const node = document.createTextNode(token); saved.range.deleteContents(); saved.range.insertNode(node); saved.range.setStartAfter(node); saved.range.collapse(true); selection.removeAllRanges(); selection.addRange(saved.range);
      updateVisualBody(visualRef.current.innerHTML); visualRef.current.focus();
    } else {
      if (visualRef.current) {
        const editor = visualRef.current;
        const content = `${editor.innerHTML}${token}`;
        editor.innerHTML = content;
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(false);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        updateVisualBody(content);
        editor.focus();
        rememberVisualSelection();
      }
      else updateBody(`${draft.body || ""}${token}`);
    }
  };
  const enterHtmlMode = () => {
    setCustomHtmlLayout(true);
    if (String(draft.body || "").trim() && !/<html\b/i.test(String(draft.body || ""))) {
      const eventTemplate = catalog.essential.concat(catalog.optional).find(item => item.value === draft.eventKey)?.body;
      updateBody(editableEmailDocument(draft.body, eventTemplate));
    }
    setMode("html");
  };
  const changeSubBrand = value => {
    if (isEditing) {
      setDraft({ ...draft, subBrand: value });
      return;
    }
    const scopedEvents = availableTravelEvents(catalog, existingTemplates, value);
    const eventKey = scopedEvents.some(item => item.value === draft.eventKey) ? draft.eventKey : scopedEvents[0]?.value || "";
    setDraft({ ...draft, subBrand: value, eventKey });
  };
  const command = name => { visualRef.current?.focus(); document.execCommand(name); updateVisualBody(visualRef.current?.innerHTML || ""); rememberVisualSelection(); };
  const writeWithAi = async () => { const subject = String(draft.subject || "").trim(); if (!subject) { notify.error("Add a subject before writing with AI."); return; } const event = catalog.essential.concat(catalog.optional).find(item => item.value === draft.eventKey); setGenerating(true); try { const result = await fetchApi("/api/ai/draft", { method: "POST", body: JSON.stringify({ subject, context: `Travel email template "${draft.name || "Untitled"}" for the ${event?.label || draft.eventKey || "selected"} event and ${brandLabel(draft.subBrand || "all")}. Use relevant Travel CRM merge fields such as {{recipient.name}} or {{trip.destination}} where appropriate.`, tone: "professional and warm" }) }); const body = aiDraftToHtml(result?.draft); if (!body) throw new Error("AI returned an empty draft."); updateBody(body); notify.success("AI draft added to the email message."); } catch (error) { notify.error(error?.message || "AI could not write this template."); } finally { setGenerating(false); } };
  return <div className="travel-modal" role="dialog" aria-modal="true"><form className="travel-template-editor card" onSubmit={event => {
    const body = customHtmlLayout && String(draft.body || "").trim() ? standaloneEmailDocument(draft.body) : undefined;
    onSave(event, body);
  }}>
    <header className="travel-template-editor-header"><h2>{isEditing ? "Edit Template" : "New Template"}</h2><div>{hasUnsavedContent && <button type="button" className="btn-secondary" onClick={event => { event.preventDefault(); event.stopPropagation(); if (isEditing) onDiscard(); else onClear(); }}>{isEditing ? "Discard changes" : "Clear draft"}</button>}<button type="button" className="travel-icon-button" onClick={onClose} aria-label="Close"><X size={18} /></button></div></header>
    <div className="travel-template-editor-content">
      <div className="travel-template-editor-fields">
        <div className="travel-template-fields"><Field label="Template Name *"><input className="input-field" required placeholder="Template name" value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} /></Field><Field label="Category"><input className="input-field" value="General" readOnly /></Field></div>
        <div className="travel-template-fields"><Field label="Event trigger *"><select className="input-field" required disabled={isEditing} value={draft.eventKey} onChange={e => setDraft({ ...draft, eventKey: e.target.value })}>{availableEvents.length === 0 ? <option value="" disabled>No available event triggers</option> : <><option value="" disabled>Select an event trigger</option>{essentialEvents.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}{optionalEvents.length > 0 && <optgroup label="Optional">{optionalEvents.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</optgroup>}</>}</select></Field><Field label="Subbrand"><select className="input-field" value={draft.subBrand} onChange={e => changeSubBrand(e.target.value)}><option value="all">All subbrands</option>{catalog.subBrands.map(item => <option key={item} value={item}>{brandLabel(item)}</option>)}</select></Field></div>
        <Field label="Subject *"><input ref={subjectRef} className="input-field" required placeholder="Subject" value={draft.subject} onFocus={() => rememberTextSelection("subject")} onSelect={() => rememberTextSelection("subject")} onChange={e => { setDraft({ ...draft, subject: e.target.value }); rememberTextSelection("subject"); }} /></Field>
      </div>
      <div className="travel-template-editor-layout">
        <section className={`travel-template-editor-main ${mobileTab === "preview" ? "mobile-hidden" : ""}`}>
          <div className="travel-editor-heading"><div className="travel-message-label">Message *</div><details ref={personalizationRef} className="travel-personalization-dropdown"><summary>+ Personalization</summary><div className="travel-personalization-menu"><label htmlFor="travel-merge-field-search">Search merge fields</label><input id="travel-merge-field-search" className="input-field" aria-label="Filter merge fields" placeholder="Filter merge fields..." value={fieldQuery} onChange={event => setFieldQuery(event.target.value)} /><small>{fieldQuery.trim() ? `${visibleFields.length} of ${fields.length}` : `${fields.length} fields`}</small><div className="travel-personalization-fields">{visibleFields.map(item => <button type="button" key={item.key} onMouseDown={event => event.preventDefault()} onClick={() => { insertField(item.key); personalizationRef.current.open = false; }}>{item.label}</button>)}</div></div></details></div>
          <div className="travel-editor-mode-tabs"><button type="button" className={mode === "visual" ? "active" : ""} onClick={() => setMode("visual")}>Visual Editor</button><button type="button" className={mode === "html" ? "active" : ""} onClick={enterHtmlMode}>HTML Editor</button></div>
          <div className="travel-editor-toolbar"><button type="button" className="btn-secondary travel-ai-write" onClick={writeWithAi} disabled={generating}><Sparkles size={14} /> {generating ? "Writing..." : "Write with AI"}</button>{[["bold", <Bold key="bold-icon" size={14} />], ["italic", <Italic key="italic-icon" size={14} />], ["underline", <Underline key="underline-icon" size={14} />], ["justifyLeft", <AlignLeft key="left-icon" size={14} />], ["justifyCenter", <AlignCenter key="center-icon" size={14} />], ["justifyRight", <AlignRight key="right-icon" size={14} />]].map(([name, icon]) => <button key={name} type="button" className="btn-secondary" onClick={() => command(name)}>{icon}</button>)}</div>
          {mode === "visual" ? <div ref={visualRef} style={{ height: editorHeight, ...visualContent.bodyStyle }} className="travel-rich-editor" contentEditable suppressContentEditableWarning role="textbox" aria-label="Email message" onInput={e => updateVisualBody(e.currentTarget.innerHTML)} onKeyUp={rememberVisualSelection} onMouseUp={rememberVisualSelection} /> : <HtmlCodeEditor ref={htmlRef} value={draft.body || ""} height={editorHeight} onSelection={() => rememberTextSelection("html")} onChange={body => { updateBody(body); rememberTextSelection("html"); }} />}
        </section>
        <aside className={`travel-template-preview ${mobileTab === "editor" ? "mobile-hidden" : ""}`}><div className="travel-preview-heading"><div><strong>Live preview</strong><small>{livePreview.subject || "Email subject"}</small></div><div className="travel-preview-controls"><button type="button" className={previewMode === "desktop" ? "active" : ""} onClick={() => setPreviewMode("desktop")}>Desktop</button><button type="button" className={previewMode === "mobile" ? "active" : ""} onClick={() => setPreviewMode("mobile")}>Mobile</button></div></div><div className={`travel-preview-canvas ${previewMode}`}><iframe title="Email live preview" sandbox="" srcDoc={livePreview.body || ""} /></div></aside>
      </div>
      <p className="travel-editor-note">HTML is sanitized before saving. The preview is isolated and merge tags are replaced with sample values only in the preview.</p>
    </div>
    <div className="travel-editor-mobile-tabs"><button type="button" className={mobileTab === "editor" ? "active" : ""} onClick={() => setMobileTab("editor")}>Editor</button><button type="button" className={mobileTab === "preview" ? "active" : ""} onClick={() => setMobileTab("preview")}>Preview</button></div><footer className="travel-template-editor-footer"><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="submit" className="btn-primary" disabled={!isEditing && availableEvents.length === 0}><Save size={14} /> {isEditing ? "Save changes" : "Save"}</button></footer></form></div>;
}

function LegacyDeliveryHistory({ logs, pagination, selectedIds, busy, onTogglePage, onToggleOne, onDelete, onOpen, onPageChange }) {
  const allSelected = logs.length > 0 && logs.every(item => selectedIds.includes(item.id));
  return <section className="card travel-delivery-history">
    <div className="travel-history-heading"><div><h2>Delivery history</h2><p>Click a record to view the subject and exact message.</p></div><div className="travel-history-actions"><label><input type="checkbox" checked={allSelected} onChange={onTogglePage} /> Select page</label><button type="button" className="btn-secondary danger" disabled={!selectedIds.length || busy} onClick={onDelete}><Trash2 size={14} /> Delete selected{selectedIds.length ? ` (${selectedIds.length})` : ""}</button></div></div>
    {busy && !logs.length ? <p>Loading delivery history...</p> : logs.length ? <div className="travel-history-list">{logs.map(item => <article className="travel-delivery-row" key={item.id} role="button" tabIndex={0} onClick={() => onOpen(item)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") onOpen(item); }}><input type="checkbox" aria-label={`Select delivery to ${item.recipientEmail}`} checked={selectedIds.includes(item.id)} onClick={event => event.stopPropagation()} onChange={() => onToggleOne(item.id)} /><span><time>{new Date(item.createdAt).toLocaleString()}</time><b>{item.eventKey}</b><small>{item.recipientEmail}</small><em>{item.subject}</em></span><strong className={String(item.status).toLowerCase()}>{item.status}{item.errorMessage ? ` Â· ${item.errorMessage}` : ""}</strong></article>)}</div> : <p className="travel-history-empty">No delivery history yet.</p>}
    <Pagination page={pagination.page || 1} pageSize={pagination.limit || HISTORY_PAGE_SIZE} total={pagination.total || 0} onChange={onPageChange} className="travel-history-pagination" />
  </section>;
}

function DeliveryHistory({ logs, pagination, selectedIds, busy, resendBusyId, onTogglePage, onToggleOne, onSelectIds, onDelete, onOpen, onResend, onPageChange }) {
  const navigate = useNavigate();
  const notify = useNotify();
  const [bulkActionsOpen, setBulkActionsOpen] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  const allSelected = logs.length > 0 && logs.every(item => selectedIds.includes(item.id));
  const resendFallback = async item => {
    try {
      const result = await fetchApi(`/api/travel/email-automation/delivery-logs/${item.id}/resend`, { method: "POST" });
      if (result?.sent === false) throw new Error(result?.message || result?.error || "Email could not be sent.");
      notify.success("Email sent successfully.");
      window.location.reload();
    } catch (error) {
      notify.info(error?.message || "Email could not be sent. Check your email provider settings.", { onClick: () => navigate("/settings") });
    }
  };
  const toggleCurrentPage = () => {
    onTogglePage();
    setBulkActionsOpen(false);
  };
  const selectAllPresent = async () => {
    setSelectingAll(true);
    try {
      const firstResponse = await fetchApi(`/api/travel/email-automation/delivery-logs?page=1&limit=100`);
      const firstLogs = Array.isArray(firstResponse) ? firstResponse : (firstResponse?.logs || []);
      const totalPages = Math.max(1, Number(firstResponse?.pagination?.totalPages) || 1);
      const remainingResponses = await Promise.all(
        Array.from({ length: totalPages - 1 }, (_, index) =>
          fetchApi(`/api/travel/email-automation/delivery-logs?page=${index + 2}&limit=100`),
        ),
      );
      const allLogs = [
        ...firstLogs,
        ...remainingResponses.flatMap(response => Array.isArray(response) ? response : (response?.logs || [])),
      ];
      onSelectIds([...new Set([...selectedIds, ...allLogs.map(item => item.id)])]);
      setBulkActionsOpen(false);
    } catch (error) {
      notify.error(error?.message || "Delivery records could not be selected.");
    } finally {
      setSelectingAll(false);
    }
  };
  const clearSelection = () => {
    selectedIds.forEach(id => onToggleOne(id));
    setBulkActionsOpen(false);
  };
  const deleteSelected = () => {
    setBulkActionsOpen(false);
    onDelete();
  };
  return <section className="card travel-delivery-history">
    <div className="travel-history-heading"><div><h2>Delivery history</h2><p>Click a record to view the subject and exact message.</p></div><div className="travel-history-actions"><div className="travel-history-bulk-actions"><button type="button" className="btn-secondary travel-history-bulk-button" onClick={() => setBulkActionsOpen(open => !open)} aria-haspopup="menu" aria-expanded={bulkActionsOpen}><SlidersHorizontal size={14} /> Bulk actions{selectedIds.length ? ` (${selectedIds.length})` : ""}{bulkActionsOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button>{bulkActionsOpen && <div className="travel-history-bulk-menu" role="menu" aria-label="Bulk actions"><strong>Bulk actions</strong><span>{selectedIds.length} selected</span><button type="button" className="btn-secondary" onClick={toggleCurrentPage}>{allSelected ? "Clear current page" : "Select current page"}</button><button type="button" className="btn-secondary" onClick={selectAllPresent} disabled={selectingAll}>{selectingAll ? "Selecting..." : "Select all present"}</button>{selectedIds.length > 0 && <button type="button" className="btn-secondary" onClick={clearSelection}>Clear selection</button>}<button type="button" className="btn-secondary danger" disabled={!selectedIds.length || busy} onClick={deleteSelected}><Trash2 size={14} /> Delete selected{selectedIds.length ? ` (${selectedIds.length})` : ""}</button></div>}</div></div></div>
    {busy && !logs.length ? <p>Loading delivery history...</p> : logs.length ? <div className="travel-history-list">{logs.map(item => <article className="travel-delivery-row" key={item.id} role="button" tabIndex={0} onClick={() => onOpen(item)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") onOpen(item); }}><input type="checkbox" aria-label={`Select delivery to ${item.recipientEmail}`} checked={selectedIds.includes(item.id)} onClick={event => event.stopPropagation()} onChange={() => onToggleOne(item.id)} /><span><time>{new Date(item.createdAt).toLocaleString()}</time><b>{item.eventKey}</b><small>{item.recipientEmail}</small><em>{item.subject}</em></span><div className="travel-delivery-result"><strong className={String(item.status).toLowerCase()}>{item.status}</strong>{item.errorMessage && <small className="travel-delivery-error">{item.errorMessage}</small>}{String(item.status).toUpperCase() === "FAILED" && <button type="button" className="btn-secondary travel-delivery-resend" aria-label={`Resend email to ${item.recipientEmail}`} disabled={resendBusyId === item.id} onClick={event => { event.stopPropagation(); if (onResend) onResend(item); else resendFallback(item); }}>{resendBusyId === item.id ? "Resendingâ€¦" : <><Send size={13} /> Resend</>}</button>}</div></article>)}</div> : <p className="travel-history-empty">No delivery history yet.</p>}
    <Pagination page={pagination.page || 1} pageSize={pagination.limit || HISTORY_PAGE_SIZE} total={pagination.total || 0} onChange={onPageChange} className="travel-history-pagination" />
  </section>;
}

export default function TravelEmailAutomation() {
  const { activeSubBrand } = useActiveSubBrand();
  const notify = useNotify();
  const [catalog, setCatalog] = useState({ essential: [], optional: [], subBrands: [] });
  const [templates, setTemplates] = useState([]);
  const [logs, setLogs] = useState([]);
  const [logPagination, setLogPagination] = useState({ page: 1, limit: HISTORY_PAGE_SIZE, total: 0, totalPages: 1 });
  const [historyPage, setHistoryPage] = useState(1);
  const [selectedLogIds, setSelectedLogIds] = useState([]);
  const [logDetail, setLogDetail] = useState(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [templateDraft, setTemplateDraft] = useState(null);
  const [savedTemplate, setSavedTemplate] = useState(null);
  const [deleteTemplate, setDeleteTemplate] = useState(null);
  const [previewData, setPreviewData] = useState(null);
  const [tab, setTab] = useState("templates");
  const [templateSearch, setTemplateSearch] = useState("");
  const [templateSubBrand, setTemplateSubBrand] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const applyLogResponse = (response, requestedPage) => {
    if (Array.isArray(response)) {
      setLogs(response);
      setLogPagination({ page: requestedPage, limit: HISTORY_PAGE_SIZE, total: response.length, totalPages: 1 });
      return;
    }
    setLogs(response?.logs || []);
    setLogPagination(response?.pagination || { page: requestedPage, limit: HISTORY_PAGE_SIZE, total: 0, totalPages: 1 });
  };

  const loadHistory = async (page = historyPage) => {
    setHistoryBusy(true);
    try {
      const response = await fetchApi(`/api/travel/email-automation/delivery-logs?page=${page}&limit=${HISTORY_PAGE_SIZE}`);
      applyLogResponse(response, page);
    } catch (e) {
      notify.error(e?.message || "Delivery history could not be loaded.");
    } finally {
      setHistoryBusy(false);
    }
  };

  const load = async () => {
    setLoading(true);
    try {
      const [meta, templateRows, logRows] = await Promise.all([
        fetchApi("/api/travel/email-automation/catalog"),
        fetchApi("/api/travel/email-automation/templates"),
        fetchApi(`/api/travel/email-automation/delivery-logs?page=${historyPage}&limit=${HISTORY_PAGE_SIZE}`),
      ]);
      setCatalog(meta);
      setTemplates(templateRows || []);
      applyLogResponse(logRows, historyPage);
      setSelectedLogIds([]);
      setError("");
    } catch (e) {
      setError(e?.message || "Could not load automation");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const visibleTemplates = useMemo(() => {
    const query = templateSearch.trim().toLowerCase();
    return templates.filter(item =>
      !HIDDEN_TEMPLATE_EVENT_KEYS.has(item.eventKey) &&
      (templateSubBrand === "all" || (item.subBrand || "all") === templateSubBrand) &&
      (!query || [item.name, item.subject, item.eventLabel, item.eventKey, item.body]
        .some(value => String(value || "").toLowerCase().includes(query))),
    ).sort((a, b) => Number(Boolean(b.isActive)) - Number(Boolean(a.isActive)));
  }, [templates, templateSearch, templateSubBrand]);
  const availableTemplateCount = templates.filter(item => !HIDDEN_TEMPLATE_EVENT_KEYS.has(item.eventKey)).length;
  const grouped = useMemo(() => visibleTemplates.reduce((map, item) => {
    (map[item.eventKey] ||= []).push(item);
    return map;
  }, {}), [visibleTemplates]);

  const updateTemplateDraft = nextDraft => {
    setTemplateDraft(current => {
      const next = typeof nextDraft === "function" ? nextDraft(current) : nextDraft;
      if (!current || !next || next.id || next.eventKey === current.eventKey) return next;
      const selected = catalog.essential.concat(catalog.optional).find(item => item.value === next.eventKey);
      if (!next.eventKey) {
        const previous = catalog.essential.concat(catalog.optional).find(item => item.value === current.eventKey);
        return {
          ...next,
          name: current.name === previous?.label ? "" : current.name,
          subject: current.subject === previous?.subject ? "" : current.subject,
          body: current.body === previous?.body ? "" : current.body,
        };
      }
      if (!selected) return next;
      const previous = catalog.essential.concat(catalog.optional).find(item => item.value === current.eventKey);
      return {
        ...next,
        name: selected.label || next.name,
        subject: selected.subject || "",
        body: (!current.eventKey && !current.body) || current.body === previous?.body ? (selected.body || "") : current.body,
      };
    });
  };

  const openNewTemplate = () => {
    const firstEvent = availableTravelEvents(catalog, templates, "all")[0];
    setSavedTemplate(null);
    setTemplateDraft({ ...EMPTY, eventKey: firstEvent?.value || "", body: firstEvent?.body || "" });
  };
  const openSavedTemplate = item => {
    const snapshot = { ...item, subBrand: item.subBrand || "all" };
    setSavedTemplate(snapshot);
    setTemplateDraft({ ...snapshot });
  };
  const clearDraft = async () => {
    if (savedTemplate) return;
    const confirmed = await notify.confirm({
      title: "Clear email draft",
      message: "Clear the unsaved template content?",
      confirmText: "Clear draft",
      destructive: true,
    });
    if (confirmed) {
      const firstEvent = availableTravelEvents(catalog, templates, "all")[0];
      setTemplateDraft({ ...EMPTY, eventKey: firstEvent?.value || "" });
    }
  };
  const discardChanges = async () => {
    if (!savedTemplate) return;
    const confirmed = await notify.confirm({
      title: "Discard template changes",
      message: "Restore the last saved version of this template? The automation will keep its current status.",
      confirmText: "Discard changes",
      destructive: true,
    });
    if (confirmed) setTemplateDraft({ ...savedTemplate });
  };

  const saveTemplate = async (event, customHtmlBody) => {
    event.preventDefault();
    try {
      const method = savedTemplate ? "PUT" : "POST";
      const url = savedTemplate ? `/api/travel/email-automation/templates/${savedTemplate.id}` : "/api/travel/email-automation/templates";
      const content = {
        ...templateContent(templateDraft),
        ...(customHtmlBody !== undefined ? { body: customHtmlBody } : {}),
      };
      const payload = savedTemplate
        ? { name: content.name, subject: content.subject, body: content.body, subBrand: content.subBrand }
        : { ...content, isActive: false };
      await fetchApi(url, { method, body: JSON.stringify(payload) });
      notify.success("Template saved.");
      setTemplateDraft(null);
      setSavedTemplate(null);
      await load();
    } catch (e) {
      notify.error(e?.message || "Template could not be saved.");
    }
  };

  const removeTemplate = async item => {
    setDeleteTemplate(item);
  };

  const confirmRemoveTemplate = async () => {
    const item = deleteTemplate;
    if (!item) return;
    setDeleteTemplate(null);
    try {
      await notify.confirm({
        title: "Delete email template",
        message: `Delete template "${item.name}"?`,
        warning: "This action cannot be undone.",
        icon: <Trash2 size={20} aria-hidden="true" />,
        confirmText: "Delete template",
        destructive: true,
        skipRender: true,
      });
      await fetchApi(`/api/travel/email-automation/templates/${item.id}`, { method: "DELETE" });
      notify.success("Template deleted.");
      await load();
    } catch (e) {
      notify.error(e?.message || "Template could not be deleted.");
    }
  };

  const preview = async item => {
    const previewBrand = item.subBrand && item.subBrand !== "all" ? item.subBrand : activeSubBrand;
    const params = new URLSearchParams();
    if (previewBrand) params.set("subBrand", previewBrand);
    const suffix = `?${params.toString()}`;
    setPreviewData(await fetchApi(`/api/travel/email-automation/templates/${item.id}/preview${suffix}`));
  };
  const toggleTemplate = async item => {
    try {
      await fetchApi(`/api/travel/email-automation/templates/${item.id}`, { method: "PUT", body: JSON.stringify({ isActive: !item.isActive }) });
      notify.success(item.isActive ? "Template paused." : "Template resumed.");
      await load();
    } catch (e) {
      notify.error(e?.message || "Template status could not be changed.");
    }
  };

  const changeHistoryPage = async page => {
    setHistoryPage(page);
    await loadHistory(page);
  };

  const toggleLogSelection = id => {
    setSelectedLogIds(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);
  };

  const toggleCurrentPage = () => {
    const pageIds = logs.map(item => item.id);
    const allSelected = pageIds.length > 0 && pageIds.every(id => selectedLogIds.includes(id));
    setSelectedLogIds(allSelected ? selectedLogIds.filter(id => !pageIds.includes(id)) : [...new Set([...selectedLogIds, ...pageIds])]);
  };

  const deleteSelectedLogs = async () => {
    const ids = [...selectedLogIds];
    if (!ids.length) return;
    const confirmed = await notify.confirm({
      title: "Delete delivery records",
      message: `Delete ${ids.length} selected delivery record${ids.length === 1 ? "" : "s"}?`,
      warning: "This action cannot be undone.",
      icon: <Trash2 size={20} aria-hidden="true" />,
      confirmText: `Delete ${ids.length} record${ids.length === 1 ? "" : "s"}`,
      destructive: true,
    });
    if (!confirmed) return;
    setHistoryBusy(true);
    try {
      let deleted = 0;
      for (let index = 0; index < ids.length; index += 200) {
        const result = await fetchApi("/api/travel/email-automation/delivery-logs/bulk-delete", { method: "POST", body: JSON.stringify({ ids: ids.slice(index, index + 200) }) });
        deleted += result?.deleted || ids.slice(index, index + 200).length;
      }
      notify.success(`${deleted} delivery record${deleted === 1 ? "" : "s"} deleted.`);
      const nextPage = logs.length === ids.length && historyPage > 1 ? historyPage - 1 : historyPage;
      setHistoryPage(nextPage);
      await loadHistory(nextPage);
    } catch (e) {
      notify.error(e?.message || "Delivery records could not be deleted.");
      setHistoryBusy(false);
    }
  };

  const openLogDetail = async item => {
    setHistoryBusy(true);
    try {
      setLogDetail(await fetchApi(`/api/travel/email-automation/delivery-logs/${item.id}`));
    } catch (e) {
      notify.error(e?.message || "Delivery message could not be loaded.");
    } finally {
      setHistoryBusy(false);
    }
  };

  return <main className="travel-page" style={{ padding: "1.5rem 2rem 2.5rem", maxWidth: 1500, margin: "0 auto" }}>
    <header className="travel-email-header"><Mail size={26} /><div><h1>Email automation</h1><p>Create Travel email templates and event triggers.</p></div><span /><button className="btn-secondary" onClick={load}><RefreshCw size={15} /> Refresh</button>{tab === "templates" && <button className="btn-primary" onClick={openNewTemplate}><Plus size={15} /> Create new template</button>}</header>
    <nav className="travel-email-tabs">{[["templates", "Email templates"], ["logs", "Delivery history"]].map(([key, label]) => <button key={key} className={tab === key ? "active" : ""} onClick={() => setTab(key)}>{label}</button>)}</nav>
    <div className="travel-email-info"><strong>Travel CRM only.</strong> Templates, recipients, and delivery history are separate from Generic and Wellness. Recipients are resolved automatically; passwords are never sent.</div>
    {loading ? <p>Loading...</p> : error ? <p>{error}</p> : tab === "templates" ? <section><div className="travel-section-heading"><div><h2>Email templates</h2><p>Each active template sends when its event trigger occurs.</p></div><span>{visibleTemplates.length}{visibleTemplates.length !== availableTemplateCount ? ` of ${availableTemplateCount}` : ""} templates</span></div><div className="travel-template-filter"><select className="input-field" aria-label="Filter templates by subbrand" value={templateSubBrand} onChange={e => setTemplateSubBrand(e.target.value)}><option value="all">All subbrands</option>{catalog.subBrands.map(item => <option key={item} value={item}>{brandLabel(item)}</option>)}</select><input className="input-field" aria-label="Search Travel email templates" placeholder="Search templates..." value={templateSearch} onChange={e => setTemplateSearch(e.target.value)} /></div><div className="travel-template-grid">{Object.values(grouped).flatMap(items => items.map(item => <article className="card" key={item.id}><div className="travel-card-heading"><div><h3>{item.name}</h3><small>{brandLabel(item.subBrand)}</small></div><button className="btn-secondary" onClick={() => preview(item)} aria-label={`Preview ${item.name}`}><Eye size={14} /></button></div><div className="travel-template-badges"><span className={`travel-template-status-badge ${item.isActive ? "running" : "paused"}`}>{item.isActive ? "Running" : "Paused"}</span></div><div className="travel-template-card-divider" /><div className="travel-template-subject"><small>Subject</small><strong>{item.subject}</strong></div><p>{String(item.body || "").replace(/<[^>]+>/g, "").slice(0, 150)}</p><div className="travel-template-actions"><div className="travel-template-controls"><button className={`btn-secondary travel-template-action travel-template-primary-action ${item.isActive ? "pause" : "run"}`} onClick={() => toggleTemplate(item)}>{item.isActive ? <Pause size={14} /> : <Play size={14} />} {item.isActive ? "Pause" : "Run"}</button><div className="travel-template-secondary-actions"><button className="btn-secondary travel-template-action edit" onClick={() => openSavedTemplate(item)}><Pencil size={14} /> Edit</button><button className="btn-secondary travel-template-action danger travel-template-delete" title={`Delete ${item.name}`} aria-label={`Delete ${item.name}`} onClick={() => removeTemplate(item)}><Trash2 size={14} /></button></div></div></div></article>))}</div></section> : <DeliveryHistory logs={logs} pagination={logPagination} selectedIds={selectedLogIds} busy={historyBusy} onTogglePage={toggleCurrentPage} onToggleOne={toggleLogSelection} onSelectIds={ids => setSelectedLogIds(ids)} onDelete={deleteSelectedLogs} onOpen={openLogDetail} onPageChange={changeHistoryPage} />}
    {templateDraft && <HtmlTravelTemplateEditor draft={templateDraft} savedTemplate={savedTemplate} setDraft={updateTemplateDraft} catalog={catalog} existingTemplates={templates} onSave={saveTemplate} onClear={clearDraft} onDiscard={discardChanges} onClose={() => { setTemplateDraft(null); setSavedTemplate(null); }} />}
    {deleteTemplate && <div className="travel-modal" role="alertdialog" aria-modal="true" aria-label="Delete template"><div className="card travel-modal-card travel-delete-template-dialog"><h2>Delete email template</h2><p>Delete template "{deleteTemplate.name}"?</p><footer><button type="button" className="btn-secondary" onClick={() => setDeleteTemplate(null)}>Cancel</button><button type="button" className="btn-primary danger" onClick={confirmRemoveTemplate}>Delete template</button></footer></div></div>}
    {previewData && <div className="travel-modal"><div className="card travel-modal-card travel-email-preview-card"><header className="travel-email-preview-header"><div><small>Preview email</small><h2>{previewData.subject}</h2></div><button type="button" className="travel-icon-button" onClick={() => setPreviewData(null)} aria-label="Close email preview"><X size={18} /></button></header><iframe className="travel-email-preview-frame" title="Rendered Travel email preview" sandbox="" srcDoc={previewData.body} /><footer><button className="btn-secondary" onClick={() => setPreviewData(null)}>Close</button></footer></div></div>}
    {logDetail && <div className="travel-modal" role="dialog" aria-modal="true" aria-label="Sent email details"><div className="card travel-modal-card travel-history-detail"><header><div><small>{logDetail.eventKey}</small><h2>{logDetail.subject}</h2></div><button type="button" className="travel-icon-button" aria-label="Close sent email details" onClick={() => setLogDetail(null)}><X size={18} /></button></header><dl><div><dt>To</dt><dd>{logDetail.recipientEmail}</dd></div><div><dt>Status</dt><dd>{logDetail.status}</dd></div><div><dt>Sent</dt><dd>{new Date(logDetail.sentAt || logDetail.createdAt).toLocaleString()}</dd></div></dl><section><h3>Message</h3>{logDetail.bodyHtml ? <iframe className="travel-email-preview-frame" title="Sent email content" sandbox="" srcDoc={logDetail.bodyHtml} /> : <p className="travel-history-unavailable">The message body was not recorded for this older delivery.</p>}</section><footer><button type="button" className="btn-secondary" onClick={() => setLogDetail(null)}>Close</button></footer></div></div>}
  </main>;
}

