"use strict";

const mediaTypes = { IMAGE: ["image/jpeg", "image/png"], VIDEO: ["video/mp4"], DOCUMENT: ["application/pdf"] };
function matchesFileFormat(file) {
  const bytes = file.buffer;
  switch (file.mimetype) {
    case "image/jpeg": return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
    case "image/png": return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    case "video/mp4": return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
    case "application/pdf": return bytes.toString("ascii", 0, 5) === "%PDF-";
    default: return false;
  }
}

function reject(message, code = "INVALID_CAMPAIGN", status = 400) {
  throw Object.assign(new Error(message), { publicCode: code, status });
}

function validateVariables(template, variables, input = {}, file, { mediaLink, card = false } = {}) {
  const header = String(template.headerType || "NONE").toUpperCase();
  let buttons;
  try { buttons = typeof template.buttons === "string" ? JSON.parse(template.buttons) : template.buttons; }
  catch { reject("Choose a template with supported buttons."); }
  const placeholder = /\{\{|\}\}/;
  if (!["TEXT", "NONE", ...Object.keys(mediaTypes)].includes(header) || placeholder.test(template.footer || "") ||
      placeholder.test((template.headerContent || "").replaceAll("{{1}}", "")) ||
      (buttons && !Array.isArray(buttons))) reject("Unsupported template components.");
  const extra = [];
  if (mediaTypes[header]) {
    if (mediaLink !== undefined) {
      let link;
      try { link = new URL(mediaLink); } catch { /* validated below */ }
      if (link?.protocol !== "https:" || link.username || link.password) reject("Enter a public HTTPS link for the " + header.toLowerCase() + " header.");
      const type = header.toLowerCase();
      extra.push({ type: "header", parameters: [{ type, [type]: { link: link.href } }] });
    } else if (!file?.size || !mediaTypes[header].includes(file.mimetype) || !matchesFileFormat(file) ||
        file.size > (header === "IMAGE" ? 5 : 16) * 1024 * 1024) reject("Choose a valid campaign " + header.toLowerCase() + ".");
  } else if (file) reject("This template does not accept a media attachment.");
  if (header === "TEXT" && template.headerContent?.includes("{{1}}")) {
    if (typeof input.headerText !== "string" || !input.headerText.trim() || input.headerText.length > 60) reject("Enter the header variable.");
    extra.push({ type: "header", parameters: [{ type: "text", text: input.headerText.trim() }] });
  }
  for (const [index, button] of (buttons || []).entries()) {
    if (!button || !["QUICK_REPLY", "URL", "PHONE_NUMBER"].includes(button.type) || placeholder.test(button.text || "")) reject("Unsupported template button.");
    if (button.type === "QUICK_REPLY" && button.text) {
      extra.push({ type: "button", sub_type: "quick_reply", index: String(index), parameters: [{ type: "payload", payload: button.text }] });
    }
    if (button.type !== "URL") continue;
    const url = button.url || "";
    if (placeholder.test(url.replace(/\{\{1\}\}$/, ""))) reject("Unsupported button URL.");
    if (url.endsWith("{{1}}")) {
      const suffix = input.buttonValues?.[index];
      if (typeof suffix !== "string" || !suffix.trim() || suffix.length > 1024) reject("Enter the button URL suffix.");
      extra.push({ type: "button", sub_type: "url", index: String(index), parameters: [{ type: "text", text: suffix.trim() }] });
    }
  }
  const tokens = [...String(template.body).matchAll(/\{\{(.*?)\}\}/g)].map(match => match[1]);
  const ordered = [...new Set(tokens)].sort((a, b) => Number(a) - Number(b));
  if ((!card && !template.body?.trim()) || placeholder.test(String(template.body || "").replace(/\{\{\d+\}\}/g, "")) ||
      ordered.some((n, i) => n !== String(i + 1)) || !Array.isArray(variables) || variables.length !== ordered.length) {
    reject("Fill every numbered template variable.");
  }
  for (const v of variables) {
    if (!v || !["name", "phone", "text"].includes(v.source) ||
        (v.source === "text" && (typeof v.value !== "string" || !v.value.trim() || v.value.length > 1024))) {
      reject("Each variable needs a recipient field or a message value.");
    }
  }
  return extra;
}

module.exports = { reject, validateVariables };
