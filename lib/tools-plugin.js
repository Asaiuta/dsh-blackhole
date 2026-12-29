// src/session-access.ts
import { deriveEventMessage } from "@deepseek-ai/dsh-session";
function readSessionEvents(session) {
  if (typeof session.snapshotEvents === "function") {
    try {
      const events = session.snapshotEvents();
      if (Array.isArray(events)) return events;
    } catch {
    }
  }
  return Array.isArray(session.events) ? session.events : [];
}
function deriveSessionMessage(session, event) {
  if (typeof session.deriveEventMessage === "function") {
    return session.deriveEventMessage(event);
  }
  try {
    return deriveEventMessage(event);
  } catch {
    return null;
  }
}

// src/recall-output.ts
var utf8Encoder = typeof TextEncoder === "function" ? new TextEncoder() : void 0;
var MAX_RECALL_OUTPUT_BYTES = 50 * 1024;
var recallUtf8ByteLength = (text) => utf8Encoder?.encode(text).byteLength ?? text.length;
var clipRecallUtf8 = (text, maxBytes) => {
  if (!Number.isFinite(maxBytes)) return text;
  if (text.length <= maxBytes && recallUtf8ByteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = recallUtf8ByteLength(character);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return text.slice(0, end);
};
function capRecallOutput(text, note = "recall response truncated at 50KB; narrow the query or drill into a specific file.") {
  if (recallUtf8ByteLength(text) <= MAX_RECALL_OUTPUT_BYTES) return text;
  const suffix = `

... (${note})`;
  const clipped = clipRecallUtf8(text, Math.max(0, MAX_RECALL_OUTPUT_BYTES - recallUtf8ByteLength(suffix)));
  return `${clipped}${suffix}`;
}

// src/recall-regex.ts
var MAX_PATTERN_CHARS = 256;
var MAX_QUANTIFIERS = 2;
var MAX_QUANTIFIER_WIDTH = 32;
var isQuantifierStart = (character) => character === "*" || character === "+" || character === "?" || character === "{";
var hasUnsafeStructure = (pattern) => {
  if (/\\(?:[1-9][0-9]*|k<[^>]+>)/u.test(pattern)) return true;
  if (pattern.includes("(?")) return true;
  const groups = [];
  let inClass = false;
  let previousWasAtom = false;
  let previousWasQuantifier = false;
  let lastAtomGroup;
  let hasAlternation = false;
  let quantifierCount = 0;
  let unboundedQuantifierCount = 0;
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "\\") {
      index += 1;
      previousWasAtom = true;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (inClass) {
      if (character === "]") inClass = false;
      continue;
    }
    if (character === "[") {
      inClass = true;
      previousWasAtom = true;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (character === "(") {
      if (pattern[index + 1] === "?") return true;
      groups.push({ hasQuantifier: false, hasAlternation: false });
      previousWasAtom = false;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (character === ")") {
      const frame = groups.pop();
      if (frame === void 0) return true;
      const parent = groups.at(-1);
      if (parent !== void 0) {
        parent.hasQuantifier ||= frame.hasQuantifier;
        parent.hasAlternation ||= frame.hasAlternation;
      }
      previousWasAtom = true;
      previousWasQuantifier = false;
      lastAtomGroup = frame;
      continue;
    }
    if (character === "|") {
      hasAlternation = true;
      const frame = groups.at(-1);
      if (frame !== void 0) frame.hasAlternation = true;
      previousWasAtom = false;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (character === "^" || character === "$") {
      previousWasAtom = false;
      previousWasQuantifier = false;
      lastAtomGroup = void 0;
      continue;
    }
    if (isQuantifierStart(character)) {
      if (character === "?" && previousWasQuantifier) continue;
      let consumed = 1;
      let unbounded = character === "*" || character === "+";
      if (character === "{") {
        const range = pattern.slice(index).match(/^\{(\d+)(?:,(\d*))?\}/u);
        if (range === null) {
          previousWasAtom = true;
          previousWasQuantifier = false;
          lastAtomGroup = void 0;
          continue;
        }
        const minimum = Number(range[1]);
        const upper = range[2];
        const hasComma = range[0].includes(",");
        const maximum = !hasComma ? minimum : upper === "" ? void 0 : Number(upper);
        if (minimum > MAX_QUANTIFIER_WIDTH || maximum === void 0 || maximum > MAX_QUANTIFIER_WIDTH || maximum - minimum > MAX_QUANTIFIER_WIDTH) return true;
        consumed = range[0].length;
        unbounded = false;
      }
      if (!previousWasAtom || previousWasQuantifier) return true;
      if (lastAtomGroup !== void 0 && (lastAtomGroup.hasQuantifier || lastAtomGroup.hasAlternation)) return true;
      quantifierCount += 1;
      if (unbounded) unboundedQuantifierCount += 1;
      const frame = groups.at(-1);
      if (frame !== void 0) frame.hasQuantifier = true;
      previousWasQuantifier = true;
      previousWasAtom = true;
      index += consumed - 1;
      continue;
    }
    previousWasAtom = true;
    previousWasQuantifier = false;
    lastAtomGroup = void 0;
  }
  if (inClass || groups.length > 0) return true;
  if (hasAlternation && unboundedQuantifierCount > 0) return true;
  if (unboundedQuantifierCount > 1 && quantifierCount > 1) return true;
  if (quantifierCount > MAX_QUANTIFIERS) return true;
  return false;
};
var termsFromQuery = (query) => query.replace(/^\/(.*)\/[a-z]*$/i, "$1").match(/[\p{L}\p{N}_-]+/gu) ?? [];
function recallQueryTerms(query) {
  return termsFromQuery(query);
}
function recallRegexFromQuery(query) {
  const wrapped = query.match(/^\/(.+)\/([a-z]*)$/i);
  if (wrapped === null) return void 0;
  const pattern = wrapped[1];
  if (pattern.length > MAX_PATTERN_CHARS || hasUnsafeStructure(pattern)) return void 0;
  const rawFlags = wrapped[2].toLocaleLowerCase();
  const flags = rawFlags.length === 0 ? "i" : rawFlags.includes("i") ? rawFlags : `${rawFlags}i`;
  try {
    return new RegExp(pattern, flags);
  } catch {
    return void 0;
  }
}

// src/forge-arguments.ts
var isForgeFileTool = (name2) => name2 === "ff_edit" || name2 === "ff_file";
function forgeFileRequests(name2, args) {
  const action = typeof args.action === "string" ? args.action : name2 === "ff_edit" ? "edit" : "";
  const mutation = name2 === "ff_edit" && action === "edit" || name2 === "ff_file" && ["create", "remove", "move", "copy_code", "move_code"].includes(action);
  if (!mutation) return [];
  const paths = [args.path, ...name2 === "ff_file" ? [args.destination] : []].filter((value) => typeof value === "string" && value.trim().length > 0).map((value) => value.trim().replaceAll("\\", "/"));
  const content = "Forge request only; consult its tool result for the outcome.\n" + JSON.stringify(args, null, 2);
  return [...new Set(paths)].map((path) => ({ path, tool: name2, content }));
}
function forgeRecallArguments(name2, args) {
  if (forgeFileRequests(name2, args).length === 0) return JSON.stringify(args);
  return JSON.stringify(Object.fromEntries(Object.entries(args).map(([key, value]) => [
    key,
    ["steps", "find", "replaceWith", "content"].includes(key) ? "[file content indexed separately]" : value
  ])));
}

// src/recall-files.ts
var PATH_KEYS = ["path", "file_path", "filePath", "file", "filename", "target"];
var MUTATION_TOOL_NAMES = /* @__PURE__ */ new Set([
  "write",
  "edit",
  "multiedit",
  "write_file",
  "edit_file",
  "apply_patch",
  "patch",
  "writefile",
  "editfile",
  "applypatch",
  "create_file",
  "createfile",
  "replace_file",
  "replacefile",
  "str_replace",
  "strreplace",
  "insert_file",
  "overwrite_file",
  "update_file",
  "updatefile",
  "diff",
  "applydiff"
]);
var isRecallFileMutationTool = (name2) => {
  if (typeof name2 !== "string") return false;
  const normalized2 = name2.trim().toLocaleLowerCase();
  if (MUTATION_TOOL_NAMES.has(normalized2)) return true;
  return /(?:^|[/.:_-])(?:write|edit|patch|replace|create|update)(?:$|[/.:_-])/u.test(normalized2) || /(?:write|edit|patch|replace|create|update)(?:_?file)?$/u.test(normalized2);
};
var asRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
var parseArguments = (value) => {
  const record2 = asRecord(value);
  if (record2 !== void 0) return record2;
  if (typeof value !== "string") return void 0;
  try {
    return asRecord(JSON.parse(value));
  } catch {
    return void 0;
  }
};
var normalizePath = (value) => value.trim().replaceAll("\\", "/");
var pathFromArguments = (args) => {
  for (const key of PATH_KEYS) {
    if (typeof args[key] === "string" && args[key].trim().length > 0) {
      return normalizePath(args[key]);
    }
  }
  return void 0;
};
var isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
var isContentBearing = (args) => {
  if (typeof args.content === "string") return true;
  if (Array.isArray(args.edits) && args.edits.length > 0 && args.edits.every(isObject)) return true;
  if (typeof args.oldText === "string" && args.edits === void 0) return true;
  if (typeof args.newText === "string" && args.edits === void 0) return true;
  return false;
};
var formatContent = (args) => {
  const sections = [];
  if (typeof args.content === "string") sections.push(args.content);
  if (Array.isArray(args.edits)) {
    if (args.edits.length > 0) {
      sections.push(args.edits.map((edit, index) => {
        const record2 = isObject(edit) ? edit : {};
        const oldText = typeof record2.oldText === "string" ? record2.oldText : "";
        const newText = typeof record2.newText === "string" ? record2.newText : "";
        return `--- edit ${index + 1} ---
${oldText}
--- becomes ---
${newText}`;
      }).join("\n\n"));
    }
  } else {
    const oldText = typeof args.oldText === "string" ? args.oldText : "";
    const newText = typeof args.newText === "string" ? args.newText : "";
    if (oldText || newText) sections.push(`--- old ---
${oldText}
--- new ---
${newText}`);
  }
  return sections.join("\n\n") || "(empty file content)";
};
function extractRecallFileOperations(message) {
  const operations = [];
  for (const block of message.content ?? []) {
    if (block.type !== "tool-call") continue;
    if (typeof block.name === "string" && isForgeFileTool(block.name)) {
      const args2 = parseArguments(block.arguments);
      if (args2) operations.push(...forgeFileRequests(block.name, args2));
      continue;
    }
    if (!isRecallFileMutationTool(block.name)) continue;
    const args = parseArguments(block.arguments);
    if (args === void 0 || !isContentBearing(args)) continue;
    const path = pathFromArguments(args);
    if (path === void 0) continue;
    operations.push({
      path,
      tool: typeof block.name === "string" && block.name.length > 0 ? block.name : "unknown",
      content: formatContent(args)
    });
  }
  return operations;
}
var utf8Encoder2 = typeof TextEncoder === "function" ? new TextEncoder() : void 0;
var byteLength = (text) => utf8Encoder2?.encode(text).byteLength ?? text.length;
var clipUtf8 = (text, maxBytes) => {
  if (!Number.isFinite(maxBytes)) return text;
  if (text.length <= maxBytes && byteLength(text) <= maxBytes) return text;
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = byteLength(character);
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += character.length;
  }
  return text.slice(0, end);
};
var clipForSearch = (text, maxBytes = 10240) => {
  if (byteLength(text) <= maxBytes) return text;
  return clipUtf8(text, maxBytes);
};
var PREVIEW_LINES = 30;
var MAX_FILE_PAGE_LINES = 1e3;
var FILE_RESPONSE_RESERVE_BYTES = 2 * 1024;
var linesByteLength = (lines) => lines.reduce(
  (total, line, index) => total + byteLength(line) + (index === 0 ? 0 : 1),
  0
);
var capLines = (lines, maxBytes) => {
  const totalBytes = linesByteLength(lines);
  const parts = [];
  let usedBytes = 0;
  let completeLines = 0;
  let truncatedInsideLine = false;
  for (const line of lines) {
    const separatorBytes = parts.length === 0 ? 0 : 1;
    const requiredBytes = separatorBytes + byteLength(line);
    if (usedBytes + requiredBytes <= maxBytes) {
      parts.push(line);
      usedBytes += requiredBytes;
      completeLines += 1;
      continue;
    }
    if (parts.length === 0) {
      const clipped = clipUtf8(line, Math.max(0, maxBytes));
      parts.push(clipped);
      usedBytes = byteLength(clipped);
      truncatedInsideLine = byteLength(clipped) < byteLength(line);
    }
    break;
  }
  const text = parts.join("\n");
  return {
    text,
    omittedBytes: Math.max(0, totalBytes - byteLength(text)),
    completeLines,
    truncatedInsideLine
  };
};
function recallFileSearchText(operations) {
  return operations.map((operation) => clipForSearch(operation.content)).join("\n");
}
var snippetFor = (text, query, regex) => {
  if (regex !== void 0) {
    regex.lastIndex = 0;
    const match = regex.exec(text);
    regex.lastIndex = 0;
    if (match !== null) {
      const start2 = Math.max(0, match.index - 60);
      const end2 = Math.min(text.length, match.index + Math.max(1, match[0].length) + 60);
      return `${start2 > 0 ? "..." : ""}${text.slice(start2, end2)}${end2 < text.length ? "..." : ""}`;
    }
  }
  const terms = recallQueryTerms(query);
  const lowered = text.toLocaleLowerCase();
  const term = terms.find((candidate) => lowered.includes(candidate.toLocaleLowerCase()));
  if (term === void 0) return void 0;
  const index = lowered.indexOf(term.toLocaleLowerCase());
  const start = Math.max(0, index - 60);
  const end = Math.min(text.length, index + term.length + 60);
  return `${start > 0 ? "..." : ""}${text.slice(start, end)}${end < text.length ? "..." : ""}`;
};
function findRecallFileMatches(operations, query) {
  const regex = recallRegexFromQuery(query);
  const terms = recallQueryTerms(query).map((term) => term.toLocaleLowerCase());
  return operations.flatMap((operation) => {
    const searchable = clipForSearch(operation.content);
    const matched = regex !== void 0 ? (regex.lastIndex = 0, regex.test(searchable)) : terms.some((term) => searchable.toLocaleLowerCase().includes(term));
    if (!matched) return [];
    const matchingLines = searchable.split("\n").filter((line) => {
      if (regex !== void 0) {
        regex.lastIndex = 0;
        return regex.test(line);
      }
      const lowered = line.toLocaleLowerCase();
      return terms.some((term) => lowered.includes(term));
    });
    return [{
      path: operation.path,
      tool: operation.tool,
      lineCount: matchingLines.length,
      snippet: snippetFor(searchable, query, regex)
    }];
  });
}
var pathMatches = (path, pattern) => path.toLocaleLowerCase().includes(pattern.toLocaleLowerCase());
var MAX_OPERATION_LIST_ENTRIES = 100;
var listOperations = (seq, operations) => {
  const visible = operations.slice(0, MAX_OPERATION_LIST_ENTRIES);
  const lines = visible.map((operation) => `  [#${seq}:${operation.path}] ${operation.tool}(${operation.path})`);
  const omitted = operations.length - visible.length;
  if (omitted > 0) lines.push(`  ... ${omitted} more operations omitted; use a more specific path.`);
  return lines.join("\n");
};
var formatOperation = (operation, seq, options) => {
  const body = operation.content;
  const allLines = body.split("\n");
  const totalLines = allLines.length;
  const previewLimit = PREVIEW_LINES;
  const header = `File: ${operation.path}
Tool: ${operation.tool}`;
  const bodyBudget = Math.max(
    0,
    MAX_RECALL_OUTPUT_BYTES - byteLength(header) - FILE_RESPONSE_RESERVE_BYTES
  );
  if (options.full) {
    const capped2 = capLines(allLines, bodyBudget);
    if (capped2.omittedBytes > 0) {
      const continuation = capped2.truncatedInsideLine ? " The 50KB cap falls inside a line; line-based paging cannot continue within that line." : ` Use #${seq}:${operation.path}:${capped2.completeLines}:${previewLimit} to continue with paged lines.`;
      return `${header}

${capped2.text}

... (${capped2.omittedBytes} more bytes \u2014 file exceeds 50KB display limit.${continuation})`;
    }
    return `${header}

${body}`;
  }
  if (options.offset !== void 0) {
    const start = Math.max(0, options.offset);
    const maxLines = Math.min(
      MAX_FILE_PAGE_LINES,
      Math.max(1, options.limit ?? previewLimit)
    );
    const end = Math.min(start + maxLines, totalLines);
    const visible = allLines.slice(start, end);
    if (visible.length === 0) return `Offset ${start} is beyond file length ${totalLines}. Use #${seq}:${operation.path} for the first ${previewLimit} lines.`;
    const capped2 = capLines(visible, bodyBudget);
    const displayedLines = capped2.truncatedInsideLine ? 1 : capped2.completeLines;
    const displayedEnd = start + Math.max(1, displayedLines);
    let output = `${header}
Lines ${start + 1}-${displayedEnd} (of ${totalLines}):

${capped2.text}`;
    if (capped2.omittedBytes > 0) {
      output += capped2.truncatedInsideLine ? `

... (${capped2.omittedBytes} more bytes in this line range \u2014 the 50KB cap falls inside a line, so line-based paging cannot continue within that line.)` : `

... (${capped2.omittedBytes} more bytes in this line range.)`;
    }
    const nextOffset = capped2.omittedBytes > 0 ? start + capped2.completeLines : end;
    if (!capped2.truncatedInsideLine && nextOffset < totalLines) {
      output += `

--- Use #${seq}:${operation.path}:${nextOffset} or #${seq}:${operation.path}:${nextOffset}:${maxLines} for next ${maxLines} lines, #${seq}:${operation.path}:full for complete ---`;
    } else if (capped2.omittedBytes === 0 && start > 0) {
      output += "\n\n(End of file)";
    }
    return output;
  }
  const previewEnd = Math.min(previewLimit, totalLines);
  const capped = capLines(allLines.slice(0, previewEnd), bodyBudget);
  let note = "";
  if (capped.omittedBytes > 0) {
    note = capped.truncatedInsideLine ? `

... (${capped.omittedBytes} more bytes in the preview \u2014 the 50KB cap falls inside a line, so line-based paging cannot continue within that line.)` : `

... (${capped.omittedBytes} more bytes in the preview \u2014 use #${seq}:${operation.path}:${capped.completeLines}:${previewLimit} to continue.)`;
  } else if (totalLines > previewEnd) {
    note = `

...(${totalLines - previewEnd} more lines \u2014 use #${seq}:${operation.path}:full for complete content, or #${seq}:${operation.path}:${previewEnd} for next ${previewLimit} lines)`;
  }
  return `${header}

${capped.text}${note}`;
};
function parseRecallDrillDown(query) {
  const match = query.match(/^#(\d+):(.+?)(?::(full|\d+(?::\d+)?))?$/iu);
  if (!match) return void 0;
  const seq = Number(match[1]);
  if (!Number.isSafeInteger(seq) || seq < 0) return void 0;
  const pathPattern = match[2];
  const suffix = match[3];
  if (suffix?.toLocaleLowerCase() === "full") return { seq, pathPattern, full: true };
  if (suffix !== void 0) {
    const parts = suffix.split(":").map(Number);
    const offset = parts[0];
    const limit = parts[1];
    if (!Number.isSafeInteger(offset) || offset < 0) return void 0;
    if (limit !== void 0 && (!Number.isSafeInteger(limit) || limit < 1)) return void 0;
    return { seq, pathPattern, full: false, offset, ...limit === void 0 ? {} : { limit } };
  }
  return { seq, pathPattern, full: false };
}
function renderRecallFileDrillDown(seq, operations, drillDown) {
  let rendered;
  if (drillDown.pathPattern.toLocaleLowerCase() === "file") {
    if (operations.length === 0) rendered = `No file content found in entry #${seq}.`;
    else if (operations.length > 1) rendered = `Entry #${seq} has ${operations.length} file operations:
${listOperations(seq, operations)}

Use #${seq}:path to drill into a specific file.`;
    else rendered = formatOperation(operations[0], seq, drillDown);
  } else {
    const matched = operations.filter((operation) => pathMatches(operation.path, drillDown.pathPattern));
    if (matched.length === 0) rendered = `No file content found in entry #${seq} for "${drillDown.pathPattern}".`;
    else if (matched.length > 1) {
      const uniquePaths = new Set(matched.map((operation) => operation.path.toLocaleLowerCase()));
      if (uniquePaths.size === 1) {
        const combined = {
          path: matched[0].path,
          tool: `${matched.map((operation) => operation.tool).join(", ")} (${matched.length} operations)`,
          content: matched.map((operation, index) => `--- operation ${index + 1} ---
${operation.content}`).join("\n\n")
        };
        rendered = formatOperation(combined, seq, drillDown);
      } else {
        rendered = `Entry #${seq} has ${matched.length} file operations matching "${drillDown.pathPattern}":
${listOperations(seq, matched)}

Use #${seq}:<more-specific-path> to drill into a specific file.`;
      }
    } else rendered = formatOperation(matched[0], seq, drillDown);
  }
  const note = rendered.includes("cannot continue within that line") ? "file drill-down response truncated at 50KB; the cap falls inside a line, so line-based paging cannot continue within that line." : "file drill-down response truncated at 50KB; narrow the path or line range.";
  return capRecallOutput(rendered, note);
}

// src/recall-snippets.ts
var MAX_SNIPPETS = 3;
var CONTEXT_CHARS = 100;
var MAX_SNIPPET_CHARS = 320;
var snippet = (text, match) => {
  let start = Math.max(0, match.start - CONTEXT_CHARS);
  let end = Math.min(text.length, match.end + CONTEXT_CHARS, start + MAX_SNIPPET_CHARS);
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start])) start -= 1;
  if (end < text.length && /[\uD800-\uDBFF]/u.test(text[end - 1])) end -= 1;
  return `${start > 0 ? "\u2026" : ""}${text.slice(start, end)}${end < text.length ? "\u2026" : ""}`;
};
function recallTranscriptSnippets(transcript, preview, query) {
  const regex = recallRegexFromQuery(query);
  if (regex !== void 0) {
    regex.lastIndex = 0;
    if (regex.test(preview)) return [];
    regex.lastIndex = 0;
    const match = regex.exec(transcript);
    return match === null || match[0].length === 0 ? [] : [snippet(transcript, { start: match.index, end: match.index + match[0].length })];
  }
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
  const phrase = literal.test(preview) ? null : literal.exec(transcript);
  const visible = new Set(recallQueryTerms(preview).map((term) => term.toLocaleLowerCase()));
  const missing = new Set(recallQueryTerms(query).map((term) => term.toLocaleLowerCase()).filter((term) => !visible.has(term)));
  const ranges = [];
  for (const match of missing.size === 0 ? [] : transcript.matchAll(/[\p{L}\p{N}_-]+/gu)) {
    if (!missing.delete(match[0].toLocaleLowerCase())) continue;
    const start = match.index, end = start + match[0].length;
    const previous = ranges.at(-1);
    if (previous !== void 0 && end - previous.start + CONTEXT_CHARS * 2 <= MAX_SNIPPET_CHARS) {
      previous.end = end;
    } else {
      ranges.push({ start, end });
    }
    if (missing.size === 0 || ranges.length === MAX_SNIPPETS) break;
  }
  if (phrase !== null && phrase[0].length > 0 && !ranges.some((range) => range.start <= phrase.index && range.end >= phrase.index + phrase[0].length)) {
    ranges.unshift({ start: phrase.index, end: phrase.index + phrase[0].length });
  }
  return ranges.slice(0, MAX_SNIPPETS).map((range) => snippet(transcript, range));
}

// src/instant.ts
var DEFAULT_NOISE_PATTERNS = [
  "<ide_opened_file>.*?</ide_opened_file>",
  "<ide_selection>.*?</ide_selection>",
  "<system-reminder>.*?</system-reminder>",
  "<command-message>.*?</command-message>",
  "<task-notification>.*?</task-notification>"
];
function compileNoisePatterns(sources) {
  return sources.map((source, index) => {
    try {
      return new RegExp(source, "s");
    } catch (error) {
      throw new Error(
        `noisePatterns[${index}] (${JSON.stringify(source)}) is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  });
}
var DEFAULT_TOOL_KEY_FIELDS = Object.freeze({
  read: "file_path",
  edit: "file_path",
  write: "file_path",
  glob: "pattern",
  grep: "pattern",
  bash: "command",
  Read: "file_path",
  Edit: "file_path",
  Write: "file_path",
  Glob: "pattern",
  Grep: "pattern",
  web_search: "query",
  skill: "name",
  ralph: "objective",
  subagent: "description",
  subagent_fork: "description",
  create_goal: "objective",
  update_goal: "objective",
  workflow: "name",
  interrupt_agent: "agent_id",
  job_kill: "job_id",
  job_output: "job_id",
  send_message: "message"
});
var DEFAULT_INSTANT_OPTIONS = {
  textTokens: 512,
  userTextTokens: 1024,
  toolCallTokens: 128,
  includeReasoning: false,
  stripNoiseXml: true,
  noisePatterns: compileNoisePatterns(DEFAULT_NOISE_PATTERNS),
  toolKeyFields: DEFAULT_TOOL_KEY_FIELDS,
  // Empty = extract the key argument for EVERY tool (pi-blackhole behavior:
  // field map → path-key fallback → first string arg → name-only), not just
  // a whitelist.  A non-empty list opts back into whitelist-only extraction.
  toolArgTools: [],
  hideTools: /* @__PURE__ */ new Set(),
  toolErrorChars: 150,
  bashCap: 120,
  collapseSkills: true,
  stripSelfTalk: true,
  mergeToolLines: true,
  toolsPerTurn: 8
};

// src/forge-evidence.ts
var OPEN = "[Forge Evidence v1]";
var HEADER = `${OPEN}
Historical tool observations, not current validation or permission. Use recall #N for the receipt; ff_history for batches/receiptRef/operationId; ff_project for current task state. Restart paged queries after cursor expiry.`;
var record = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
function readForgeReceipt(event) {
  if (event.type !== "tool/result" || !Number.isSafeInteger(event.seq) || Number(event.seq) < 0) return;
  const data = record(event.data), message = record(data?.message);
  if (!message || message.isError === true) return;
  const evidence = record(record(data?.meta)?.forgeEvidence);
  if (!evidence || evidence.version !== 1 || typeof evidence.workspace !== "string" || !["ff_edit", "ff_file", "ff_history", "ff_rollback", "ff_project", "ff_trace"].includes(String(evidence.tool)) || typeof evidence.action !== "string" || typeof evidence.committed !== "boolean" || !record(evidence.request) || !record(evidence.result)) return;
  return { seq: Number(event.seq), evidence };
}
var forgeReceiptLine = (receipt) => `FORGE #${receipt.seq} ${JSON.stringify(receipt.evidence)}`;

// src/om/ledger.ts
import { createHash } from "node:crypto";

// src/om/sources.ts
import { deriveEventMessage as deriveEventMessage2 } from "@deepseek-ai/dsh-session";

// src/requirements.ts
var ruleWordPattern = (han, english, flags = "iu") => new RegExp(`${han.join("|")}|(?<![a-z])(?:${english.join("|")})(?![a-z])`, flags);
var RULE_WORDS_EN = [
  "don[\u2019']t",
  "do not",
  "never",
  "must",
  "only",
  "avoid(?:s|ing)?",
  "always",
  "prefer(?:s|red|ably|ences?)?",
  "please use"
];
var RULE_WORD_RE = ruleWordPattern([
  "\u4E0D\u8981",
  "\u7981\u6B62",
  "\u4E0D\u5F97",
  "\u4E0D\u8BB8",
  "\u4E0D\u80FD",
  "\u4E0D\u7528",
  "\u4E0D\u5FC5",
  "\u5FC5\u987B",
  "\u53EA\u80FD",
  "\u53EA\u5141\u8BB8",
  "\u4EC5\u5141\u8BB8",
  "\u5148\u522B",
  "\u4FDD\u6301",
  "\u7528\u4E2D\u6587",
  "\u4E0D\u6539"
], RULE_WORDS_EN);
var PREFERENCE_WORD_RE = ruleWordPattern(["\u504F\u597D", "\u66F4\u559C\u6B22"], ["prefer(?:s|red|ably|ences?)?", "rather"]);
var REVOCATION_RE = /撤销|改为|现在可以|不再要求|(?<![只仅])允许|取消|解除|可以改|不必再/i;
var SENTENCE_RE = /[^。！？；!？?\n]+[。！？；!?]?/gu;
var REQUIREMENT_PREFIX_RE = /^(?:用户要求(?:是)?|要求|约束|限制)[:：]?\s*/u;
var STRIP_MARKERS_RE = ruleWordPattern([
  "\u4E0D\u8981",
  "\u7981\u6B62",
  "\u4E0D\u5F97",
  "\u4E0D\u8BB8",
  "\u4E0D\u80FD",
  "\u4E0D\u7528",
  "\u4E0D\u5FC5",
  "\u5FC5\u987B",
  "\u53EA\u80FD",
  "\u5148\u522B",
  "\u4FDD\u6301",
  "\u7528\u4E2D\u6587",
  "\u4E0D\u6539",
  "\u64A4\u9500",
  "\u6539\u4E3A",
  "\u73B0\u5728\u53EF\u4EE5",
  "\u4E0D\u518D\u8981\u6C42",
  "\u5141\u8BB8",
  "\u53D6\u6D88",
  "\u89E3\u9664"
], RULE_WORDS_EN, "giu");
var clean = (text) => text.replace(/\s+/gu, " ").trim();
var normalized = (text) => clean(text).replace(/[“”"'‘’「」『』]/gu, "").replace(/[。！？；!?.,，、：:]/gu, "").toLocaleLowerCase();
var idFor = (kind, sourceSeq, text) => `${kind}:${sourceSeq}:${normalized(text)}`;
var containsRuleWord = (text) => RULE_WORD_RE.test(text);
var ENUMERATED_RE = /^\s*\d+[.)]\s*\S/u;
var WHOLE_MESSAGE_CHARS = 120;
function literalRequirementSentences(text) {
  return (text.match(SENTENCE_RE) ?? []).map((sentence) => sentence.trim()).filter(Boolean);
}
function splitRequirementSentences(text) {
  return literalRequirementSentences(text).map(clean);
}
var makeRequirement = (kind, text, sourceSeq) => ({
  id: idFor(kind, sourceSeq, text),
  kind,
  text: clean(text),
  sourceSeq,
  status: "active",
  evidence: sourceSeq >= 0 ? [sourceSeq] : []
});
function parseRequirementText(text, sourceSeq = -1) {
  const sentences = splitRequirementSentences(text);
  const whole = clean(text);
  const result = [];
  const enumerated = [];
  let dropped = 0;
  sentences.forEach((sentence, index) => {
    const value = sentence.replace(REQUIREMENT_PREFIX_RE, "").trim();
    if (!value) return;
    if (!/[\p{L}\p{N}]/u.test(value)) return;
    if (REVOCATION_RE.test(value)) {
      result.push(makeRequirement("revocation", value, sourceSeq));
    } else if (containsRuleWord(value)) {
      const preference = PREFERENCE_WORD_RE.test(value);
      result.push(makeRequirement(preference ? "preference" : "constraint", value, sourceSeq));
    } else if (index === 0) {
      result.push(makeRequirement("goal", value, sourceSeq));
    } else if (ENUMERATED_RE.test(sentence)) {
      enumerated.push(makeRequirement("constraint", value, sourceSeq));
    } else {
      dropped += 1;
    }
  });
  if (dropped > 0 && whole.length > 0 && whole.length <= WHOLE_MESSAGE_CHARS && !REVOCATION_RE.test(whole)) {
    const kind = PREFERENCE_WORD_RE.test(whole) ? "preference" : containsRuleWord(whole) ? "constraint" : "goal";
    return [makeRequirement(kind, whole, sourceSeq)];
  }
  result.push(...enumerated);
  return result;
}

// src/om/protection.ts
var ENGLISH_REVOCATION = /^(?:please\s+)?(?:revoke|withdraw|cancel|lift)\b|\b(?:you (?:may|can) now|now (?:you )?(?:may|can|allow)|no longer (?:require|need)|(?:constraint|restriction|preference) (?:is )?revoked)\b/iu;
var NEGATED_REVOCATION = /(?:不要|禁止|不得|不许|不能|不应|不用|别)\s*(?:撤销|取消|解除|允许)|\b(?:do not|don[’']t|never|must not)\s+(?:revoke|withdraw|cancel|lift|allow)\b/iu;
var ENGLISH_IMPERATIVE = /^(?:please\s+)?(?:use (?!of\b)|keep\b|preserve\b|prefer\b|avoid\b|never\b|always\b|must\b|only\b)/iu;
function normalizeConstraintClause(text) {
  return text.trim().replace(/[。.!！;；]+$/u, "").trim();
}
function legacyPinText(text) {
  const clause = normalizeConstraintClause(text.normalize("NFC").replace(/\s+/gu, " ").replace(/[,，]\s*/gu, "\uFF0C"));
  if (/[/\\]|\w\.\w|--\w|\x60/u.test(clause)) return clause;
  return clause.toLowerCase();
}
var ABBREVIATIONS = /* @__PURE__ */ new Set(["mr", "mrs", "ms", "dr", "prof", "vs", "etc", "eg", "ie", "fig", "no"]);
var ABBREVIATION_LOOKBEHIND = Math.max(...[...ABBREVIATIONS].map((word) => word.length)) + 1;
function ruleClauses(text) {
  const withStops = text.replace(/\.(\s+)(?=[\p{L}\p{N}])/gu, (match, _space, offset) => {
    const start = Math.max(0, offset - ABBREVIATION_LOOKBEHIND);
    const word = /[a-z]+$/iu.exec(text.slice(start, offset))?.[0]?.toLowerCase();
    return word !== void 0 && (word.length === 1 || ABBREVIATIONS.has(word)) ? match : ".\n";
  }).replace(/;\s*/gu, ";\n");
  const sentences = literalRequirementSentences(withStops);
  return sentences.flatMap((sentence) => {
    const pieces = sentence.split(/([,，]\s*)/u);
    const clauses = [];
    for (let index = 0; index < pieces.length; index += 2) {
      const piece = pieces[index];
      const independent = parseRequirementText(piece).some((rule) => rule.kind !== "goal") || PREFERENCE_WORD_RE.test(piece) || ENGLISH_IMPERATIVE.test(piece) || /^[\p{L}\p{N}_/.\- ]{1,80}(?:是|为|已|正在|=|\b(?:is|are|was|were|has|have|runs?|listens?)\b)/iu.test(piece);
      if (clauses.length === 0 || independent) clauses.push(piece);
      else clauses[clauses.length - 1] += pieces[index - 1] + piece;
    }
    return clauses.filter(Boolean);
  });
}
function userRuleEvidence(text, sourceSeq) {
  const constraints = [];
  const revocations = [];
  const revocationPositions = [];
  for (const [index, sentence] of ruleClauses(text).entries()) {
    const parsed = parseRequirementText(sentence, sourceSeq);
    const negatedRevocation = NEGATED_REVOCATION.test(sentence);
    if (!negatedRevocation && (parsed.some((rule2) => rule2.kind === "revocation") || ENGLISH_REVOCATION.test(sentence))) {
      revocations.push(sentence);
      revocationPositions.push(index);
      continue;
    }
    const rule = parsed.find((rule2) => rule2.kind === "constraint" || rule2.kind === "preference");
    if (rule === void 0 && !negatedRevocation && !ENGLISH_IMPERATIVE.test(sentence) && !PREFERENCE_WORD_RE.test(sentence)) continue;
    constraints.push(Object.freeze({
      id: `c:${sourceSeq}:${index}`,
      sourceSeq,
      text: sentence,
      kind: rule?.kind === "preference" || PREFERENCE_WORD_RE.test(sentence) ? "preference" : "constraint"
    }));
  }
  return { constraints: Object.freeze(constraints), revocations: Object.freeze(revocations), revocationPositions: Object.freeze(revocationPositions) };
}
function ruleTarget(text) {
  return normalizeConstraintClause(text.replace(/^(?:please\s+)?(?:do not|don[’']t|must not|must|never|always|only|avoid|please|you (?:may|can) now|now (?:you )?(?:may|can|allow)|no longer (?:require|need)|revoke|withdraw|cancel|lift|(?:the )?(?:constraint|restriction|preference)|prefer(?:ences?)?)\b/giu, " ").replace(/^不改/u, "\u6539").replace(/^(?:不要|禁止|不得|不许|不能|不用再|不用|不必再|不必|必须|只能|只允许|仅允许|保持|偏好|更喜欢|撤销|现在允许|现在可以|不再要求|取消|解除|不必再|可以|允许|改为)+/u, "").replace(/偏好(?=[。.!！]?$)/u, "").replace(/了[。！？!?]?$/u, "").trimStart().replace(/^(?:修改|改)\s*(?=\S)/u, "\u6539"));
}
function constraintKeys(text) {
  const target = ruleTarget(text);
  const keys2 = [`literal:${normalizeConstraintClause(text)}`];
  if (target) keys2.push(`target:${target}`);
  return keys2;
}
function revocationKeys(text) {
  if (/[?？]\s*$/u.test(text)) return [];
  const quoted = [...text.matchAll(/(?:撤销|取消|解除|不再要求)\s*(?:(?:以下|这条|这项|该)?(?:约束|规则|限制|偏好))?\s*[:：]?\s*[“"「『]([^”"」』]+)[”"」』]|(?:revoke|withdraw|cancel|lift|no longer require)\s+(?:(?:the|this|that)\s+)?(?:(?:rule|constraint|restriction|preference)\s*:?\s*)?[“"'‘]([^”"'’]+)[”"'’]/giu)].map((match) => match[1] ?? match[2]);
  const keys2 = quoted.map((value) => `literal:${normalizeConstraintClause(value)}`);
  const target = ruleTarget(text);
  if (target) keys2.push(`target:${target}`);
  return keys2;
}
function constraintIdsMatch(observation, constraints) {
  return observation.protected === observation.constraintIds.length > 0 && observation.constraintIds.every((id) => {
    const rule = constraints.get(id);
    return rule !== void 0 && observation.sourceEventSeqs.includes(rule.sourceSeq) && normalizeConstraintClause(observation.content) === normalizeConstraintClause(rule.text);
  });
}

// src/om/sources.ts
var recallTools = /* @__PURE__ */ new Set(["recall", "memory_recall", "session_event_read", "session_event_search", "session_search"]);
var bodyKeys = /* @__PURE__ */ new Set(["content", "text", "newText", "oldText", "new_string", "old_string", "replacement", "replace", "find"]);
var object = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
function messageOf(event) {
  try {
    return deriveEventMessage2(event);
  } catch {
    return null;
  }
}
function withoutFileBodies(value) {
  if (Array.isArray(value)) return value.map(withoutFileBodies);
  const record2 = object(value);
  if (record2 === void 0) return value;
  return Object.fromEntries(Object.entries(record2).map(([key, child]) => [
    key,
    bodyKeys.has(key) && typeof child === "string" ? { omittedFileBodyChars: child.length } : withoutFileBodies(child)
  ]));
}
function attachmentText(type, value) {
  const attachment = object(value);
  const details = {};
  for (const key of ["id", "key", "path", "uri", "url", "name", "mimeType", "mime", "byteLength", "size", "width", "height"]) {
    const detail = attachment?.[key];
    if (typeof detail === "string") {
      if ((key === "uri" || key === "url") && /^data:/iu.test(detail)) continue;
      details[key] = detail;
    } else if (typeof detail === "number" && Number.isFinite(detail)) details[key] = detail;
  }
  return `[${type} reference ${JSON.stringify(details)}]`;
}
function renderSource(message, toolName) {
  const lines = [];
  for (const block of message.content) {
    if (block.type === "text") lines.push(block.text);
    else if (block.type === "image" || block.type === "file") lines.push(attachmentText(block.type, block.attachment));
    else if (block.type === "tool-call" && !recallTools.has(block.name)) {
      let args = block.arguments;
      try {
        args = JSON.parse(block.arguments);
      } catch {
      }
      if (isRecallFileMutationTool(block.name)) args = withoutFileBodies(args);
      lines.push(`[tool request, not proof of success] ${block.name} ${JSON.stringify(args)}`);
    }
  }
  const body = lines.filter(Boolean).join("\n");
  if (message.role === "tool" && (body || message.isError)) {
    return `[tool ${message.isError ? "error" : "result"} ${JSON.stringify(toolName ?? "unknown")}]
${body || "(no error text)"}`;
  }
  return body ? `[${message.role}]
${body}` : "";
}
function collectMemorySources(events) {
  const ordered = events.every((event, i) => Number.isSafeInteger(event.seq) && (i === 0 || event.seq >= events[i - 1].seq)) ? events : events.filter((event) => Number.isSafeInteger(event.seq)).sort((left, right) => left.seq - right.seq);
  return collectOrderedSources(ordered, /* @__PURE__ */ new Map());
}
var NO_RULES = { constraints: Object.freeze([]), revocations: Object.freeze([]), revocationPositions: Object.freeze([]) };
function collectOrderedSources(events, toolNames) {
  const sources = [];
  for (const event of events) {
    if (!Number.isSafeInteger(event.seq) || event.seq < 0) continue;
    if (event.type === "tool/call") {
      const data = object(event.data);
      if (typeof data?.callId === "string" && typeof data.name === "string") toolNames.set(data.callId, data.name);
    }
    if (!["user/message", "assistant/message", "tool/result"].includes(event.type ?? "")) continue;
    const surfaceOp = event.surfaceOp;
    if (typeof surfaceOp === "object" && surfaceOp !== null) continue;
    const message = messageOf(event);
    if (message === null) continue;
    if (event.type === "assistant/message") {
      for (const block of message.content) if (block.type === "tool-call") toolNames.set(block.id, block.name);
    }
    if (message.role === "user" && message.source.kind !== "user") continue;
    if (message.role === "tool" && recallTools.has(toolNames.get(message.toolCallId) ?? "")) continue;
    const rendered = renderSource(message, message.role === "tool" ? toolNames.get(message.toolCallId) : void 0);
    if (!rendered) continue;
    const text = event.type === "assistant/message" && object(event.data)?.interrupted === true ? `[interrupted assistant response]
${rendered}` : rendered;
    const userText = message.role === "user" ? message.content.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n") : "";
    const rules = message.role === "user" ? userRuleEvidence(userText, event.seq) : NO_RULES;
    sources.push(Object.freeze({
      seq: event.seq,
      text,
      time: Number.isSafeInteger(event.time) && event.time >= 0 ? event.time : 0,
      protected: rules.constraints.length > 0,
      constraints: rules.constraints,
      revocations: rules.revocations,
      revocationPositions: rules.revocationPositions
    }));
  }
  return sources;
}
function revocationCheck(sources) {
  const constraints = /* @__PURE__ */ new Map();
  const bySeq = /* @__PURE__ */ new Map();
  function add(source) {
    for (const rule of source.constraints) constraints.set(rule.id, rule);
    if (!source.revocations.length) return;
    const targets = /* @__PURE__ */ new Map();
    for (const [index, text] of source.revocations.entries()) {
      for (const key of revocationKeys(text)) {
        const positions = targets.get(key) ?? /* @__PURE__ */ new Map();
        positions.set(text, source.revocationPositions?.[index] ?? -1);
        targets.set(key, positions);
      }
    }
    bySeq.set(source.seq, targets);
  }
  function matches(id, seq) {
    const texts = /* @__PURE__ */ new Set();
    const rule = constraints.get(id);
    const targets = bySeq.get(seq);
    if (!rule || !targets || seq < rule.sourceSeq) return texts;
    const index = Number(id.split(":")[2]);
    for (const key of constraintKeys(rule.text)) {
      for (const [text, position] of targets.get(key) ?? []) {
        if (seq > rule.sourceSeq || position > index) texts.add(text);
      }
    }
    return texts;
  }
  function permits(previous, next) {
    return !previous.protected || previous.constraintIds.length > 0 && previous.constraintIds.every((id) => next.sourceEventSeqs.some((seq) => matches(id, seq).size > 0));
  }
  function revokedPins(pins, seq) {
    const result = /* @__PURE__ */ new Map();
    for (const pin of pins) {
      const clauses = pin.constraintIds.map((id) => matches(id, seq));
      for (const text of clauses[0] ?? []) {
        if (!clauses.every((clause) => clause.has(text))) continue;
        const ids = result.get(text) ?? [];
        ids.push(pin.id);
        result.set(text, ids);
      }
    }
    return result;
  }
  for (const source of sources) add(source);
  return { constraints, permits, revokedPins, add };
}

// src/om/ledger.ts
var OM_OBSERVATIONS = "plugin:dsh-blackhole/om/v2/observations";
var OM_REFLECTIONS = "plugin:dsh-blackhole/om/v2/reflections";
var OM_DROPS = "plugin:dsh-blackhole/om/v2/drops";
function memoryId(kind, content, version) {
  const input = `${kind}\0${content}${version ? `\0${version}` : ""}`;
  return createHash("sha256").update(input).digest("hex").slice(0, 12);
}
function isMemoryId(value) {
  return typeof value === "string" && /^[0-9a-f]{12}$/u.test(value);
}
var nonNegativeInteger = (value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
function objectShape(value, required, optional = []) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const allowed = /* @__PURE__ */ new Set([...required, ...optional]);
  return required.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => allowed.has(key));
}
function inlineMemoryContent(value) {
  return typeof value === "string" && value.length <= 2e3 && value.trim().length > 0 && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value);
}
function needsRuleReplay(source, activePinCount) {
  return source.constraints.length + source.revocations.length >= 128 || source.constraints.some((rule) => !inlineMemoryContent(rule.text)) || source.revocations.some((text) => !inlineMemoryContent(text)) || source.revocations.length > 0 && activePinCount + source.constraints.length > 128;
}
function automaticObservations(sources, activePins, check, derive = false) {
  const records = [];
  const candidates = check && sources.some((source) => source.revocations.length) ? [...activePins] : void 0;
  for (const source of [...sources].sort((left, right) => left.seq - right.seq)) {
    for (const rule of source.constraints) {
      if (rule.sourceSeq !== source.seq || !/^c:\d+:\d+$/u.test(rule.id) || !rule.text.trim() || !derive && !inlineMemoryContent(rule.text)) throw new Error("invalid or oversized source constraint");
      const pin = {
        id: memoryId("observation", rule.text, `pin:${rule.id}`),
        content: rule.text,
        time: source.time,
        relevance: "high",
        sourceEventSeqs: [source.seq],
        constraintIds: [rule.id],
        protected: true,
        supersedes: []
      };
      records.push(pin);
      candidates?.push(pin);
    }
    if (!source.revocations.length || !check || !candidates) continue;
    const revoked = check.revokedPins(candidates, source.seq);
    for (const text of new Set(source.revocations)) {
      const next = {
        id: memoryId("observation", text, `revocation:${source.seq}`),
        content: text,
        time: source.time,
        relevance: "high",
        sourceEventSeqs: [source.seq],
        constraintIds: [],
        protected: false,
        supersedes: []
      };
      const supersedes = [...new Set(revoked.get(text))];
      if (!derive && (supersedes.length > 128 || !inlineMemoryContent(text))) throw new Error("user revocation exceeds complete batch limits");
      if (supersedes.length > 0) records.push({ ...next, supersedes });
    }
  }
  return derive ? records.map((record2) => ({ ...record2, derived: true })) : records;
}
function relevanceShape(value) {
  return value === "low" || value === "medium" || value === "high" || value === "critical";
}
function uniqueArray(value, predicate, nonEmpty = false) {
  if (!Array.isArray(value) || value.length > 128 || nonEmpty && value.length === 0) return false;
  const seen = /* @__PURE__ */ new Set();
  for (const entry of value) {
    if (!predicate(entry) || seen.has(entry)) return false;
    seen.add(entry);
  }
  return true;
}
var CACHE_COUNTERS = ["cacheReadTokens", "cacheWriteTokens"];
function validCacheCounters(value) {
  return CACHE_COUNTERS.every((key) => value[key] === void 0 || nonNegativeInteger(value[key]));
}
function usageShape(value, stage) {
  if (value === void 0) return true;
  return objectShape(value, ["stage", "provider", "model"], ["inputTokens", "outputTokens", ...CACHE_COUNTERS]) && validCacheCounters(value) && value.stage === stage && inlineMemoryContent(value.provider) && inlineMemoryContent(value.model) && (value.inputTokens === void 0 || nonNegativeInteger(value.inputTokens)) && (value.outputTokens === void 0 || nonNegativeInteger(value.outputTokens));
}
function observationShape(value) {
  return objectShape(value, ["id", "content", "time", "relevance", "sourceEventSeqs", "constraintIds", "protected", "supersedes"]) && isMemoryId(value.id) && inlineMemoryContent(value.content) && nonNegativeInteger(value.time) && relevanceShape(value.relevance) && typeof value.protected === "boolean" && uniqueArray(value.sourceEventSeqs, nonNegativeInteger, true) && uniqueArray(value.constraintIds, (id) => typeof id === "string" && /^c:\d+:\d+$/u.test(id)) && value.protected === value.constraintIds.length > 0 && uniqueArray(value.supersedes, isMemoryId);
}
function reflectionShape(value) {
  return objectShape(value, ["id", "content", "time", "relevance", "supportingObservationIds", "supersedes"]) && isMemoryId(value.id) && inlineMemoryContent(value.content) && nonNegativeInteger(value.time) && relevanceShape(value.relevance) && uniqueArray(value.supportingObservationIds, isMemoryId, true) && uniqueArray(value.supersedes, isMemoryId);
}
function observationBatchShape(value) {
  return objectShape(value, ["version", "throughSeq", "sourceSeqs", "observations"], ["usage", "earlierParts", "sourceRules"]) && (value.sourceRules === void 0 || value.sourceRules === "derive") && (value.earlierParts === void 0 || value.usage !== void 0 && objectShape(value.earlierParts, ["calls", "inputTokens", "outputTokens"], CACHE_COUNTERS) && validCacheCounters(value.earlierParts) && nonNegativeInteger(value.earlierParts.calls) && value.earlierParts.calls > 0 && nonNegativeInteger(value.earlierParts.inputTokens) && nonNegativeInteger(value.earlierParts.outputTokens)) && value.version === 2 && nonNegativeInteger(value.throughSeq) && uniqueArray(value.sourceSeqs, nonNegativeInteger) && Array.isArray(value.observations) && value.observations.length <= 128 && [...value.observations].every(observationShape) && usageShape(value.usage, "observer");
}
function reflectionBatchShape(value) {
  return objectShape(value, ["version", "throughSeq", "reflections"], ["usage"]) && value.version === 2 && nonNegativeInteger(value.throughSeq) && Array.isArray(value.reflections) && value.reflections.length <= 128 && [...value.reflections].every(reflectionShape) && usageShape(value.usage, "reflector");
}
function dropBatchShape(value) {
  return objectShape(value, ["version", "observationIds"], ["usage"]) && value.version === 2 && uniqueArray(value.observationIds, isMemoryId) && usageShape(value.usage, "dropper");
}
function isProtectedObservation(value) {
  return value.protected;
}
function copyObservation(value) {
  return Object.freeze({
    ...value,
    constraintIds: Object.freeze([...value.constraintIds]),
    sourceEventSeqs: Object.freeze([...value.sourceEventSeqs]),
    supersedes: Object.freeze([...value.supersedes])
  });
}
function copyReflection(value) {
  return Object.freeze({
    ...value,
    supportingObservationIds: Object.freeze([...value.supportingObservationIds]),
    supersedes: Object.freeze([...value.supersedes])
  });
}
function createReplay() {
  const observations = /* @__PURE__ */ new Map();
  const reflections = /* @__PURE__ */ new Map();
  const activePins = /* @__PURE__ */ new Map();
  const droppedIds = /* @__PURE__ */ new Set();
  const supersededIds = /* @__PURE__ */ new Set();
  const collisionIds = /* @__PURE__ */ new Set();
  const sourceEntries = [];
  const evidence = revocationCheck([]);
  const { constraints } = evidence;
  const committedRecordSeqs = [];
  const duplicateSourceSeqs = /* @__PURE__ */ new Set();
  const seenSeqs = /* @__PURE__ */ new Set();
  let lastSeq = -1;
  let observedThroughSeq = -1;
  let reflectedThroughSeq = -1;
  let invalidRecords = 0;
  let firstPending = 0;
  function indexSources(sources) {
    for (const source of sources) {
      if (sourceEntries.at(-1)?.seq === source.seq) duplicateSourceSeqs.add(source.seq);
      sourceEntries.push(source);
      evidence.add(source);
    }
  }
  function restoreObservation(record2) {
    const rule = record2.constraintIds.length === 1 ? constraints.get(record2.constraintIds[0]) : void 0;
    if (!rule || record2.content === rule.text) return copyObservation(record2);
    const compact = rule.text.replace(/\s+/gu, " ").replace(/[,，]\s*/gu, "\uFF0C");
    const version = `pin:${rule.id}`;
    const historical = record2.content === compact && record2.id === memoryId("observation", compact, version);
    const original = record2.id === memoryId("observation", rule.text, version) && legacyPinText(record2.content) === legacyPinText(rule.text);
    if (!historical && !original) return copyObservation(record2);
    return copyObservation({ ...record2, content: rule.text, ...!inlineMemoryContent(rule.text) && { derived: true } });
  }
  function hasCollision(entries, kind, commit) {
    const staged = /* @__PURE__ */ new Map();
    let collision = false;
    for (const entry of entries) {
      const sameKind = kind === "observation" ? observations.get(entry.id) : reflections.get(entry.id);
      const otherKind = kind === "observation" ? reflections.get(entry.id) : observations.get(entry.id);
      const previousContent = sameKind?.content ?? staged.get(entry.id);
      if (otherKind !== void 0 || previousContent !== void 0 && previousContent !== entry.content) {
        if (commit) collisionIds.add(entry.id);
        collision = true;
      }
      if (!staged.has(entry.id)) staged.set(entry.id, entry.content);
    }
    return collision;
  }
  function observe(batch, through, commit) {
    if (batch.throughSeq < observedThroughSeq || batch.throughSeq >= through || !seenSeqs.has(batch.throughSeq)) return false;
    const end = firstPending + batch.sourceSeqs.length;
    if (end > sourceEntries.length || end < sourceEntries.length && sourceEntries[end].seq <= batch.throughSeq) return false;
    const delivered = new Set(batch.sourceSeqs);
    for (let i = firstPending; i < end; i++) {
      const { seq } = sourceEntries[i];
      if (seq > batch.throughSeq || !delivered.has(seq) || !seenSeqs.has(seq) || duplicateSourceSeqs.has(seq)) return false;
    }
    let staged = batch.observations.map(restoreObservation);
    if (batch.sourceRules === "derive") {
      const source = sourceEntries[firstPending];
      if (delivered.size !== 1 || source?.seq !== batch.throughSeq || !needsRuleReplay(source, activePins.size) || staged.some(isProtectedObservation)) return false;
      const rules = automaticObservations([source], activePins.values(), evidence, true);
      staged = [...rules.map(copyObservation), ...staged];
    }
    const stagedPins = /* @__PURE__ */ new Map();
    for (const observation of staged) {
      if (!constraintIdsMatch(observation, constraints) || !observation.sourceEventSeqs.every((seq) => delivered.has(seq))) return false;
      for (const id of observation.supersedes) {
        const previous = observations.get(id) ?? stagedPins.get(id);
        if (id === observation.id || !previous || !evidence.permits(previous, observation)) return false;
      }
      if (observation.protected && !stagedPins.has(observation.id)) stagedPins.set(observation.id, observation);
    }
    if (hasCollision(staged, "observation", commit)) return false;
    if (!commit) return true;
    const derivedContents = new Set(staged.filter((record2) => record2.derived).map((record2) => record2.content));
    for (const observation of staged) {
      if (observations.has(observation.id) || !observation.derived && derivedContents.has(observation.content)) continue;
      observations.set(observation.id, observation);
      if (observation.protected) activePins.set(observation.id, observation);
      for (const id of observation.supersedes) {
        supersededIds.add(id);
        activePins.delete(id);
      }
    }
    observedThroughSeq = batch.throughSeq;
    firstPending = end;
    return true;
  }
  function reflect(batch, through, commit) {
    if (batch.throughSeq < reflectedThroughSeq || batch.throughSeq > observedThroughSeq || batch.throughSeq >= through || !seenSeqs.has(batch.throughSeq)) return false;
    for (const reflection of batch.reflections) {
      for (const id of reflection.supportingObservationIds) {
        const observation = observations.get(id);
        if (!observation || observation.sourceEventSeqs.some((seq) => seq > batch.throughSeq)) return false;
      }
      for (const id of reflection.supersedes) {
        const previous = reflections.get(id);
        if (id === reflection.id || !previous) return false;
        for (const supportId of previous.supportingObservationIds) {
          if (!observations.get(supportId).protected || reflection.supportingObservationIds.includes(supportId)) continue;
          if (!supersededIds.has(supportId) || !reflection.supportingObservationIds.some((nextId) => observations.get(nextId).supersedes.includes(supportId))) return false;
        }
      }
    }
    if (hasCollision(batch.reflections, "reflection", commit)) return false;
    if (!commit) return true;
    for (const reflection of batch.reflections) {
      if (reflections.has(reflection.id)) continue;
      reflections.set(reflection.id, copyReflection(reflection));
      for (const id of reflection.supersedes) supersededIds.add(id);
    }
    reflectedThroughSeq = batch.throughSeq;
    return true;
  }
  function apply2(event, commit) {
    if (event.ignorable !== true || !nonNegativeInteger(event.seq) || event.seq <= lastSeq) return false;
    const batch = event.data;
    switch (event.type) {
      case OM_OBSERVATIONS:
        return observationBatchShape(batch) && observe(batch, event.seq, commit);
      case OM_REFLECTIONS:
        return reflectionBatchShape(batch) && reflect(batch, event.seq, commit);
      case OM_DROPS:
        if (!dropBatchShape(batch)) return false;
        for (const id of batch.observationIds) {
          const observation = observations.get(id);
          if (!observation || droppedIds.has(id) || supersededIds.has(id) || observation.protected) return false;
        }
        if (commit) for (const id of batch.observationIds) droppedIds.add(id);
        return true;
      default:
        return false;
    }
  }
  function append(events, start) {
    for (let i = start; i < events.length; i++) {
      const event = events[i];
      if (event.type === OM_OBSERVATIONS || event.type === OM_REFLECTIONS || event.type === OM_DROPS) {
        if (apply2(event, true)) committedRecordSeqs.push(event.seq);
        else invalidRecords++;
      }
      if (nonNegativeInteger(event.seq)) {
        seenSeqs.add(event.seq);
        lastSeq = Math.max(lastSeq, event.seq);
      }
    }
  }
  function snapshot() {
    const superseded = new Set(supersededIds);
    for (const reflection of reflections.values()) {
      if (reflection.supportingObservationIds.some((id) => superseded.has(id))) superseded.add(reflection.id);
    }
    return {
      observations: new Map(observations),
      reflections: new Map(reflections),
      committedRecordSeqs: Object.freeze([...committedRecordSeqs]),
      activeObservations: [...observations.values()].filter((record2) => !droppedIds.has(record2.id) && !superseded.has(record2.id)),
      activeReflections: [...reflections.values()].filter((record2) => !superseded.has(record2.id)),
      droppedIds: new Set(droppedIds),
      supersededIds: superseded,
      observedThroughSeq,
      reflectedThroughSeq,
      invalidRecords,
      collisions: [...collisionIds]
    };
  }
  return { indexSources, sourceEntries, append, snapshot, accepts: (event) => apply2(event, false) };
}
function replayAll(events) {
  const state = createReplay();
  state.indexSources(collectMemorySources(events));
  state.append(events, 0);
  return state;
}
function foldMemoryLedger(events) {
  return replayAll(events).snapshot();
}

// src/om/recall.ts
var MAX_PAGE_ITEMS = 8;
var DEFAULT_PAGE_ITEMS = 5;
var MAX_SOURCE_CHARS = 4096;
var MAX_SOURCE_BYTES = 4096;
var MAX_CONTENT_BYTES = 4096;
var MAX_SUPPORT_CONTENT_BYTES = 512;
var sliceChars = (text, maxChars) => {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, Math.floor(maxChars));
  const last = text.charCodeAt(end - 1);
  if (last >= 55296 && last <= 56319) end -= 1;
  return text.slice(0, end);
};
var clippedContent = (text, maxBytes) => {
  const visible = clipRecallUtf8(text, maxBytes);
  return visible.length === text.length ? text : `${visible}
[memory content clipped]`;
};
var isObservation = (record2) => "sourceEventSeqs" in record2;
var recordsOf = (ledger) => [...ledger.observations.values(), ...ledger.reflections.values()].sort((a, b) => a.id.localeCompare(b.id));
var recordStates = (ledger, id) => {
  const states = [];
  if (ledger.droppedIds.has(id)) states.push("dropped");
  if (ledger.supersededIds.has(id)) states.push("superseded");
  if (ledger.collisions.includes(id)) states.push("ambiguous ID");
  if (states.length === 0) states.push("active");
  return states;
};
var refs = (values, prefix = "") => {
  const visible = values.slice(0, MAX_PAGE_ITEMS).map((value) => `${prefix}${value}`);
  return `${visible.join(", ") || "(none)"}${values.length > visible.length ? `; ${values.length - visible.length} more` : ""}`;
};
var recordHeader = (ledger, record2) => `om:${record2.id} [${isObservation(record2) ? "observation" : "reflection"}; ${recordStates(ledger, record2.id).join("; ")}; ${record2.relevance}${isObservation(record2) && record2.protected ? "; protected" : ""}]`;
var recordSummary = (ledger, record2, maxBytes = MAX_CONTENT_BYTES) => {
  if (ledger.collisions.includes(record2.id)) {
    return `${recordHeader(ledger, record2)}
Ambiguous memory ID: content and exact sources cannot be resolved.`;
  }
  const provenance = isObservation(record2) ? `Sources (${record2.sourceEventSeqs.length}): ${refs(record2.sourceEventSeqs, "#")}` : `Supporting observations (${record2.supportingObservationIds.length}): ${refs(record2.supportingObservationIds, "om:")}`;
  const corrections = record2.supersedes.length > 0 ? `
Supersedes: ${refs(record2.supersedes, "om:")}` : "";
  const constraints = isObservation(record2) && record2.constraintIds.length > 0 ? `
User constraints: ${refs(record2.constraintIds)}` : "";
  return `${recordHeader(ledger, record2)}
${clippedContent(record2.content, maxBytes)}
${provenance}${constraints}${corrections}`;
};
function scopeMemoryLedger(ledger, lineageSeqs) {
  if (lineageSeqs === void 0) return ledger;
  const allowed = new Set(lineageSeqs);
  const observations = new Map([...ledger.observations].filter(([, record2]) => record2.sourceEventSeqs.every((seq) => allowed.has(seq))));
  const reflections = new Map([...ledger.reflections].filter(([, record2]) => record2.supportingObservationIds.every((id) => !ledger.observations.has(id) || observations.has(id))));
  const visibleIds = /* @__PURE__ */ new Set([...observations.keys(), ...reflections.keys()]);
  return {
    ...ledger,
    observations,
    reflections,
    activeObservations: ledger.activeObservations.filter((record2) => observations.has(record2.id)),
    activeReflections: ledger.activeReflections.filter((record2) => reflections.has(record2.id)),
    droppedIds: new Set([...ledger.droppedIds].filter((id) => visibleIds.has(id))),
    supersededIds: new Set([...ledger.supersededIds].filter((id) => visibleIds.has(id))),
    collisions: ledger.collisions.filter((id) => visibleIds.has(id))
  };
}
var paging = (total, params) => {
  const pageSize = Number.isSafeInteger(params.limit) && params.limit > 0 ? Math.min(MAX_PAGE_ITEMS, params.limit) : DEFAULT_PAGE_ITEMS;
  const explicitOffset = Number.isSafeInteger(params.offset) && params.offset >= 0 ? params.offset : void 0;
  const page = explicitOffset === void 0 ? Number.isSafeInteger(params.page) && params.page > 0 ? params.page : 1 : Math.floor(explicitOffset / pageSize) + 1;
  return { page, offset: explicitOffset ?? (page - 1) * pageSize, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
};
var nextPage = (query, total, page) => page.offset + page.pageSize < total ? `
--- Use query:'${query}' offset:${page.offset + page.pageSize} limit:${page.pageSize} (page:${page.page + 1}) for more memory details ---` : "";
var detailsOf = (ledger, record2) => {
  if (isObservation(record2)) return record2.sourceEventSeqs.map((sourceSeq) => ({ observation: record2, sourceSeq }));
  return record2.supportingObservationIds.flatMap((supportId) => {
    if (ledger.collisions.includes(supportId)) return [{ supportId, problem: "ambiguous supporting observation ID; exact sources unavailable" }];
    const observation = ledger.observations.get(supportId);
    if (observation === void 0) return [{ supportId, problem: "missing supporting observation" }];
    if (observation.sourceEventSeqs.length === 0) return [{ observation, supportId, problem: "supporting observation has no source events" }];
    return observation.sourceEventSeqs.map((sourceSeq) => ({ observation, sourceSeq, supportId }));
  });
};
var emptyResult = (text) => ({ text, total: 0, page: 1, totalPages: 1, sourceSeqs: [] });
var objectRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
var rejectedRecordDiagnostic = (session, id, fullLedger, ledger) => {
  const allowed = session.lineageSeqs === void 0 ? void 0 : new Set(session.lineageSeqs);
  const eventSeqs = new Set(session.events.map((event) => event.seq));
  for (const event of session.events) {
    if (event.ignorable !== true || event.type !== OM_OBSERVATIONS && event.type !== OM_REFLECTIONS) continue;
    const batch = objectRecord(event.data);
    const candidates = event.type === OM_OBSERVATIONS ? batch?.observations : batch?.reflections;
    if (!Array.isArray(candidates)) continue;
    const rejected = candidates.map(objectRecord).find((record2) => record2?.id === id);
    if (rejected === void 0) continue;
    if (event.type === OM_OBSERVATIONS && Array.isArray(rejected.sourceEventSeqs)) {
      const sources = rejected.sourceEventSeqs.filter((seq) => typeof seq === "number" && Number.isSafeInteger(seq) && seq >= 0);
      if (allowed !== void 0 && sources.some((seq) => !allowed.has(seq))) {
        return `OM memory ${id} is outside the selected source scope. Use scope:'all' to reach other branches.`;
      }
      const missing = sources.filter((seq) => !eventSeqs.has(seq));
      if (missing.length > 0) return `OM memory ${id} not found: rejected observation has missing source events ${refs(missing, "#")}. Use om:status to inspect invalid records.`;
    }
    if (event.type === OM_REFLECTIONS && Array.isArray(rejected.supportingObservationIds)) {
      const supports = rejected.supportingObservationIds.filter(isMemoryId);
      if (supports.some((support) => fullLedger.observations.has(support) && !ledger.observations.has(support))) {
        return `OM memory ${id} is outside the selected source scope. Use scope:'all' to reach other branches.`;
      }
      const missing = supports.filter((support) => !fullLedger.observations.has(support));
      if (missing.length > 0) return `OM memory ${id} not found: rejected reflection has missing supporting observations ${refs(missing, "om:")}. Use om:status to inspect invalid records.`;
    }
    return `OM memory ${id} not found: record was not admitted to the OM ledger. Use om:status to inspect invalid records.`;
  }
  return void 0;
};
function recallMemory(session, query, params, renderSource2) {
  const normalized2 = query.trim();
  const validId = (value) => isMemoryId(value);
  const id = validId(normalized2) ? normalized2 : normalized2.startsWith("om:") && validId(normalized2.slice(3)) ? normalized2.slice(3) : void 0;
  if (id === void 0 && !normalized2.startsWith("om:")) return void 0;
  if (id === void 0 && normalized2 !== "om:list" && normalized2 !== "om:status") {
    return emptyResult("Unknown OM query. Use om:list, om:status, or om:<12-character lowercase hex ID>.");
  }
  const fullLedger = foldMemoryLedger(session.events);
  const ledger = scopeMemoryLedger(fullLedger, session.lineageSeqs);
  if (normalized2 === "om:status") {
    const text = `OM status
Observed through seq: ${ledger.observedThroughSeq}
Reflected through seq: ${ledger.reflectedThroughSeq}
Observations: ${ledger.observations.size} (${ledger.activeObservations.length} active)
Reflections: ${ledger.reflections.size} (${ledger.activeReflections.length} active)
Dropped: ${ledger.droppedIds.size}
Superseded: ${ledger.supersededIds.size}
Collisions: ${ledger.collisions.length}${ledger.collisions.length ? ` \u2014 ${refs(ledger.collisions, "om:")}` : ""}
Invalid records: ${ledger.invalidRecords}
Use om:list to browse memory IDs${session.lineageSeqs === void 0 ? "." : " in the selected source scope."}`;
    return { text: capRecallOutput(text), total: ledger.observations.size + ledger.reflections.size, page: 1, totalPages: 1, sourceSeqs: [] };
  }
  if (normalized2 === "om:list") {
    const records = recordsOf(ledger);
    const page2 = paging(records.length, params);
    const visible2 = records.slice(page2.offset, page2.offset + page2.pageSize);
    const text = `OM memories \u2014 Page ${page2.page}/${page2.totalPages} (${records.length} total; stable ID order)

${visible2.map((record3) => recordSummary(ledger, record3)).join("\n\n") || "No OM memories on this page."}
Use query:'om:<ID>' for supporting observations and source events.${nextPage("om:list", records.length, page2)}`;
    return { text: capRecallOutput(text), total: records.length, page: page2.page, totalPages: page2.totalPages, sourceSeqs: [] };
  }
  if (fullLedger.collisions.includes(id)) {
    return emptyResult(`Ambiguous OM memory ID ${id}: conflicting records exist; exact content and source events cannot be resolved. Use om:status or om:list.`);
  }
  const record2 = ledger.observations.get(id) ?? ledger.reflections.get(id);
  if (record2 === void 0) {
    const outside = fullLedger.observations.has(id) || fullLedger.reflections.has(id);
    return emptyResult(outside ? `OM memory ${id} is outside the selected source scope. Use scope:'all' to reach other branches.` : rejectedRecordDiagnostic(session, id, fullLedger, ledger) ?? `OM memory ${id} not found. Use om:list to browse available memory IDs.`);
  }
  const details = detailsOf(ledger, record2);
  const page = paging(details.length, params);
  const visible = details.slice(page.offset, page.offset + page.pageSize);
  const lines = [recordSummary(ledger, record2), `Source details \u2014 Page ${page.page}/${page.totalPages} (${details.length} total)`];
  const shownObservations = /* @__PURE__ */ new Set();
  const shownSources = /* @__PURE__ */ new Set();
  const sourceSeqs = [];
  for (const detail of visible) {
    if (detail.observation !== void 0 && !isObservation(record2) && !shownObservations.has(detail.observation.id)) {
      shownObservations.add(detail.observation.id);
      lines.push(recordSummary(ledger, detail.observation, MAX_SUPPORT_CONTENT_BYTES));
    }
    if (detail.problem !== void 0) lines.push(`om:${detail.supportId ?? detail.observation?.id}: ${detail.problem}.`);
    if (detail.sourceSeq === void 0 || shownSources.has(detail.sourceSeq)) continue;
    shownSources.add(detail.sourceSeq);
    const raw = renderSource2(detail.sourceSeq);
    if (raw === void 0) {
      lines.push(`Source #${detail.sourceSeq}: missing source event or unavailable transcript rendering.`);
      continue;
    }
    sourceSeqs.push(detail.sourceSeq);
    const source = clipRecallUtf8(sliceChars(raw, MAX_SOURCE_CHARS), MAX_SOURCE_BYTES);
    lines.push(`Source #${detail.sourceSeq}
${source}${source.length === raw.length ? "" : `
[source excerpt clipped; use query:'#${detail.sourceSeq}' for full prose/results and #${detail.sourceSeq}:path for file content]`}`);
  }
  if (visible.length === 0) lines.push("No source details on this page.");
  lines.push(`Use query:'om:${record2.id}' to retain this full memory ID; query:'#N' expands a source without exposing file bodies.${nextPage(`om:${record2.id}`, details.length, page)}`);
  return {
    text: capRecallOutput(lines.join("\n\n"), `OM response truncated at 50KB; use query:'om:${record2.id}' offset:${page.offset + page.pageSize} limit:${page.pageSize} for subsequent source details.`),
    total: details.length,
    page: page.page,
    totalPages: page.totalPages,
    sourceSeqs
  };
}
function relatedMemory(ledger, seqs, maxChars = 4096) {
  if (seqs.size === 0 || ledger.observations.size === 0 && ledger.reflections.size === 0) return "";
  const observations = [...ledger.observations.values()].filter((record2) => record2.sourceEventSeqs.some((seq) => seqs.has(seq)));
  const observationIds = new Set(observations.map((record2) => record2.id));
  const reflections = [...ledger.reflections.values()].filter((record2) => record2.supportingObservationIds.some((id) => observationIds.has(id)));
  const records = [...observations, ...reflections].sort((a, b) => a.id.localeCompare(b.id));
  if (records.length === 0) return "";
  const budget = Number.isFinite(maxChars) ? Math.max(0, Math.min(MAX_RECALL_OUTPUT_BYTES, Math.floor(maxChars))) : 4096;
  const footer = "\nUse om:list or a shown om:<ID> for memory details.";
  const header = `Related OM memories (${records.length})`;
  const lines = [];
  let remaining = budget - header.length - footer.length - 64;
  for (const record2 of records.slice(0, MAX_PAGE_ITEMS)) {
    const metadata = recordHeader(ledger, record2);
    const provenance = ledger.collisions.includes(record2.id) ? "ambiguous identity; exact source linkage unavailable" : isObservation(record2) ? `sources ${refs(record2.sourceEventSeqs.filter((seq) => seqs.has(seq)), "#")}` : `supports ${refs(record2.supportingObservationIds.filter((id) => observationIds.has(id)), "om:")}`;
    const base = `
- ${metadata} \u2014 ${provenance}`;
    if (base.length > remaining) break;
    const preview = ledger.collisions.includes(record2.id) ? "" : sliceChars(record2.content, 512).replace(/\s+/gu, " ");
    const content = sliceChars(preview, Math.min(256, Math.max(0, remaining - base.length - 3)));
    const line = `${base}${content ? `: ${content}${content.length < preview.length || record2.content.length > 512 ? "\u2026" : ""}` : ""}`;
    lines.push(line);
    remaining -= line.length;
  }
  const omitted = records.length - lines.length;
  const omission = omitted > 0 ? `
${omitted} more related memories omitted.` : "";
  const text = `${header}${lines.join("")}${omission}${footer}`;
  return text.length <= budget ? text : sliceChars("Use om:list for related memory IDs.", budget);
}

// src/recall.ts
var PAGE_SIZE = 5;
var DEFAULT_RECENT = 25;
var USER_TEXT_PREVIEW_CHARS = 300;
var TOOL_RESULT_PREVIEW_CHARS = 200;
var TOOL_ARGS_PREVIEW_CHARS = 300;
var TOOL_ARGS_EXPANDED_CHARS = 2e3;
var SEARCH_BLOCK_CHARS = 10240;
var MAX_RESULT_ENTRIES = 100;
var MAX_EXPANSION_ENTRIES = 50;
var MAX_FILE_MATCH_NOTES = 100;
var PATH_KEYS2 = ["path", "file_path", "filePath", "file", "filename", "target"];
var FILE_CONTENT_KEYS = [
  "content",
  "contents",
  "edits",
  "oldText",
  "old_text",
  "newText",
  "new_text",
  "patch",
  "diff",
  "body",
  "source"
];
var recallIndexCache = /* @__PURE__ */ new WeakMap();
var transcriptCorpora = /* @__PURE__ */ new WeakMap();
var sessionRecallCaches = /* @__PURE__ */ new Map();
var rankingIndexes = /* @__PURE__ */ new WeakMap();
var rankingShapeCache = /* @__PURE__ */ new Map();
var entryIds = /* @__PURE__ */ new WeakMap();
var nextEntryId = 1;
var rankingShape = (entries, mode) => {
  const ids = entries.map((entry) => {
    let id = entryIds.get(entry);
    if (id === void 0) {
      id = nextEntryId++;
      entryIds.set(entry, id);
    }
    return id;
  });
  return `${mode}:${ids.join(",")}`;
};
var cacheIdentity = (session) => {
  const lineage = session.lineageId ?? (session.lineageSeqs === void 0 ? "*" : [...session.lineageSeqs].sort((a, b) => a - b).join(","));
  return `${session.sessionId ?? "object"}|${lineage}`;
};
var asRecord2 = (value) => typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
var asText = (value) => typeof value === "string" ? value : "";
var sliceChars2 = (text, maxChars) => {
  if (text.length <= maxChars) return text;
  let end = Math.max(0, maxChars);
  const trailingCodeUnit = text.charCodeAt(end - 1);
  if (trailingCodeUnit >= 55296 && trailingCodeUnit <= 56319) end -= 1;
  return text.slice(0, end);
};
var clipChars = (text, maxChars) => text.length <= maxChars ? text : `${sliceChars2(text, maxChars)}\u2026`;
var flattenBlocks = (blocks, maxChars = Number.POSITIVE_INFINITY) => {
  const parts = [];
  let remaining = maxChars;
  for (const block of blocks ?? []) {
    if (remaining <= 0) break;
    const separatorChars = parts.length === 0 ? 0 : 1;
    const available = Math.max(0, remaining - separatorChars);
    let text = "";
    if (block.type === "text" || block.type === "reasoning") text = asText(block.text);
    else if (block.type === "tool-result") text = flattenBlocks(block.content, available);
    else if (block.type === "image") text = "[image]";
    else if (block.type === "document") text = "[document]";
    if (!text) continue;
    const visible = sliceChars2(text, available);
    if (!visible) break;
    parts.push(visible);
    remaining -= separatorChars + visible.length;
    if (visible.length < text.length) break;
  }
  return parts.join("\n");
};
var parseArgs = (value) => {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) return value;
  if (typeof value !== "string") return void 0;
  try {
    return asRecord2(JSON.parse(value));
  } catch {
    return void 0;
  }
};
var filePathFromBlock = (block) => {
  if (block.type !== "tool-call") return void 0;
  const args = parseArgs(block.arguments);
  if (args === void 0) return void 0;
  for (const key of PATH_KEYS2) {
    if (typeof args[key] === "string" && args[key].trim()) return args[key].replaceAll("\\", "/");
  }
  return void 0;
};
var searchArguments = (args, rendered, toolName) => {
  if (args !== void 0 && isForgeFileTool(toolName)) return forgeRecallArguments(toolName, args);
  const mutationTool = isRecallFileMutationTool(toolName);
  if (args === void 0) {
    return mutationTool ? "[file arguments omitted; invalid tool-call JSON]" : rendered;
  }
  const projected = { ...args };
  let redacted = false;
  if (mutationTool) {
    const visibleKeys = new Set(PATH_KEYS2);
    for (const [key, value] of Object.entries(projected)) {
      if (visibleKeys.has(key) && typeof value === "string") continue;
      if (FILE_CONTENT_KEYS.includes(key) || typeof value === "string" || Array.isArray(value) || typeof value === "object") {
        projected[key] = "[file content indexed separately]";
        redacted = true;
      }
    }
  }
  return redacted ? JSON.stringify(projected) : rendered;
};
var displayArguments = (args, rendered, path, seq, toolName, limit = TOOL_ARGS_PREVIEW_CHARS) => {
  const indexed = searchArguments(args, rendered, toolName);
  const redaction = "[file content indexed separately]";
  const visible = path === void 0 ? indexed.replaceAll(redaction, "[file content omitted; no file path]") : indexed.replaceAll(redaction, `[file content omitted; use #${seq}:${path}]`);
  return clipChars(visible, limit);
};
var renderExpandedMessage = (message, seq) => {
  const role = message.role === "assistant" ? "assistant" : "user";
  const lines = [];
  const blocks = message.content ?? [];
  const callLines = /* @__PURE__ */ new Map();
  let reserved = 0;
  blocks.forEach((block, index) => {
    if (block.type !== "tool-call") return;
    const name2 = typeof block.name === "string" ? block.name : "unknown";
    const args = parseArgs(block.arguments);
    const path = filePathFromBlock(block);
    const argumentText = args === void 0 ? asText(block.arguments) : JSON.stringify(args);
    const visibleArguments = displayArguments(args, argumentText, path, seq, name2, TOOL_ARGS_EXPANDED_CHARS);
    const line = `* ${name2}${visibleArguments ? ` ${visibleArguments}` : ""}`;
    callLines.set(index, line);
    reserved += recallUtf8ByteLength(line) + 1;
  });
  let proseBudget = Math.max(0, MAX_RECALL_OUTPUT_BYTES - Math.min(reserved, MAX_RECALL_OUTPUT_BYTES / 2));
  let remainingBytes = MAX_RECALL_OUTPUT_BYTES;
  const pushLine = (line, limit = remainingBytes) => {
    const separatorBytes = lines.length === 0 ? 0 : recallUtf8ByteLength("\n");
    const available = Math.max(0, Math.min(remainingBytes, limit) - separatorBytes);
    const visible = clipRecallUtf8(line, available);
    if (!visible) return false;
    lines.push(visible);
    remainingBytes -= separatorBytes + recallUtf8ByteLength(visible);
    return visible.length === line.length;
  };
  pushLine(`[${role}]`);
  for (const [index, block] of blocks.entries()) {
    if (remainingBytes <= 0) break;
    if (block.type === "text" || block.type === "reasoning") {
      const text = asText(block.text).trim();
      if (!text) continue;
      const before = remainingBytes;
      const complete = pushLine(text, proseBudget);
      proseBudget = Math.max(0, proseBudget - (before - remainingBytes));
      if (!complete && proseBudget <= 0) continue;
      continue;
    }
    if (block.type === "tool-call") {
      const line = callLines.get(index);
      if (line !== void 0) pushLine(line);
      continue;
    }
    if (block.type === "tool-result") {
      const resultText = flattenBlocks(block.content, remainingBytes) || "(empty)";
      if (!pushLine(`[tool-result${block.isError ? " error" : ""}] ${resultText}`)) break;
      continue;
    }
    if ((block.type === "image" || block.type === "document") && !pushLine(`[${block.type}]`)) break;
  }
  pushLine(`(seq ${seq})`);
  return lines.join("\n");
};
var renderMessage = (message, seq) => {
  const role = message.role === "assistant" ? "assistant" : "user";
  const lines = [`[${role}]`];
  const searchLines = [`[${role}]`];
  const files = [];
  const toolCallIds = [];
  for (const block of message.content ?? []) {
    if (block.type === "text" || block.type === "reasoning") {
      const text2 = asText(block.text).trim();
      if (text2) {
        lines.push(clipChars(text2, USER_TEXT_PREVIEW_CHARS));
        searchLines.push(clipChars(text2, SEARCH_BLOCK_CHARS));
      }
      continue;
    }
    if (block.type === "tool-call") {
      const name2 = typeof block.name === "string" ? block.name : "unknown";
      const args = parseArgs(block.arguments);
      const path = filePathFromBlock(block);
      if (path !== void 0) files.push(path);
      if (typeof block.id === "string") toolCallIds.push(block.id);
      const argumentText = args === void 0 ? asText(block.arguments) : JSON.stringify(args);
      const indexedArguments = searchArguments(args, argumentText, name2);
      const visibleArguments = displayArguments(args, argumentText, path, seq, name2);
      lines.push(`* ${name2}${visibleArguments ? ` ${visibleArguments}` : ""}`);
      searchLines.push(`* ${name2}${indexedArguments ? ` ${clipChars(indexedArguments, SEARCH_BLOCK_CHARS)}` : ""}`);
      continue;
    }
    if (block.type === "tool-result") {
      const toolCallId = typeof block.toolCallId === "string" ? block.toolCallId : "";
      if (toolCallId) toolCallIds.push(toolCallId);
      const resultText = flattenBlocks(block.content, SEARCH_BLOCK_CHARS) || "(empty)";
      const resultPrefix = `[tool-result${block.isError ? " error" : ""}] `;
      lines.push(`${resultPrefix}${clipChars(resultText, TOOL_RESULT_PREVIEW_CHARS)}`);
      searchLines.push(`${resultPrefix}${clipChars(resultText, SEARCH_BLOCK_CHARS)}`);
      continue;
    }
    if (block.type === "image" || block.type === "document") {
      lines.push(`[${block.type}]`);
      searchLines.push(`[${block.type}]`);
    }
  }
  lines.push(`(seq ${seq})`);
  searchLines.push(`(seq ${seq})`);
  const text = lines.join("\n");
  const fileOperations = extractRecallFileOperations(message);
  const transcriptText = searchLines.join("\n");
  return {
    text,
    getExpandedText: () => renderExpandedMessage(message, seq),
    files: [.../* @__PURE__ */ new Set([...files, ...fileOperations.map((operation) => operation.path)])],
    fileOperations,
    searchText: `${transcriptText}
${recallFileSearchText(fileOperations)}`.trim(),
    transcriptText,
    toolCallIds: [...new Set(toolCallIds)]
  };
};
function buildRecallEntry(session, event, message = session.deriveEventMessage(event)) {
  if (!Number.isSafeInteger(event.seq)) return void 0;
  if (message === null) return void 0;
  const receipt = readForgeReceipt(event);
  if (receipt) message = { ...message, content: [{ type: "text", text: forgeReceiptLine(receipt) }, ...message.content ?? []] };
  const rendered = renderMessage(message, event.seq);
  let expandedText;
  const entry = {
    seq: event.seq,
    id: typeof message.id === "string" ? message.id : `seq-${event.seq}`,
    message,
    text: rendered.text,
    get expandedText() {
      expandedText ??= rendered.getExpandedText();
      return expandedText;
    },
    files: rendered.files,
    fileOperations: rendered.fileOperations,
    searchText: rendered.searchText,
    toolCallIds: rendered.toolCallIds
  };
  Object.defineProperty(entry, "expandedText", { enumerable: false });
  transcriptCorpora.set(entry, rendered.transcriptText);
  return entry;
}
function indexRecallSession(session) {
  const identity = cacheIdentity(session);
  const objectKey = session;
  const previous = session.sessionId === void 0 ? recallIndexCache.get(objectKey) : sessionRecallCaches.get(identity);
  const events = session.events.filter((event) => Number.isSafeInteger(event.seq));
  const latestSeq = events.reduce((latest, event) => Math.max(latest, event.seq), -1);
  const currentBySeq = new Map(events.map((event) => [event.seq, event]));
  const canAppend = previous !== void 0 && previous.identity === identity && events.length >= previous.eventBySeq.size && [...previous.eventBySeq.entries()].every(([seq, event]) => currentBySeq.get(seq) === event);
  const buildEntry = (event) => buildRecallEntry(session, event);
  if (canAppend && previous !== void 0) {
    if (events.length === previous.eventBySeq.size) return previous.entries;
    const oldEntries = previous.entries;
    const oldRanking = rankingIndexes.get(oldEntries);
    const appended = [];
    for (const event of events) {
      if (previous.eventBySeq.has(event.seq)) continue;
      const entry = buildEntry(event);
      if (entry !== void 0) {
        previous.entriesBySeq.set(event.seq, entry);
        appended.push(entry);
      }
      previous.eventBySeq.set(event.seq, event);
    }
    previous.entries = [...previous.entriesBySeq.values()].sort((a, b) => a.seq - b.seq);
    previous.latestSeq = latestSeq;
    if (oldRanking !== void 0) {
      const next = /* @__PURE__ */ new Map();
      for (const [mode, index] of oldRanking) {
        const copy = {
          tokensBySeq: new Map(index.tokensBySeq),
          documentFrequency: new Map(index.documentFrequency),
          tokenCountBySeq: new Map(index.tokenCountBySeq),
          totalTokens: index.totalTokens
        };
        for (const entry of appended) addRankingEntry(copy, entry, mode);
        next.set(mode, copy);
        rankingShapeCache.set(rankingShape(previous.entries, mode), copy);
      }
      rankingIndexes.set(previous.entries, next);
    }
    return previous.entries;
  }
  const entriesBySeq = /* @__PURE__ */ new Map();
  const eventBySeq = /* @__PURE__ */ new Map();
  for (const event of events) {
    const entry = buildEntry(event);
    if (entry !== void 0) entriesBySeq.set(event.seq, entry);
    eventBySeq.set(event.seq, event);
  }
  const cache = {
    identity,
    entriesBySeq,
    eventBySeq,
    entries: [...entriesBySeq.values()].sort((a, b) => a.seq - b.seq),
    latestSeq
  };
  recallIndexCache.set(objectKey, cache);
  if (session.sessionId !== void 0) {
    sessionRecallCaches.set(identity, cache);
    if (sessionRecallCaches.size > 64) sessionRecallCaches.delete(sessionRecallCaches.keys().next().value);
  }
  return cache.entries;
}
var normalizeQuery = (query) => (query ?? "").trim();
var parseEntryReference = (query) => {
  const match = query.match(/^#(\d+)$/u);
  if (match === null) return void 0;
  const seq = Number(match[1]);
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : void 0;
};
var termsOf = (query) => recallQueryTerms(query).map((term) => term.toLocaleLowerCase());
var corpusForMode = (entry, mode) => mode === "file" ? recallFileSearchText(entry.fileOperations) : entry.searchText;
function addRankingEntry(index, entry, mode) {
  const tokens = termsOf(corpusForMode(entry, mode));
  index.tokensBySeq.set(entry.seq, tokens);
  index.tokenCountBySeq.set(entry.seq, tokens.length);
  index.totalTokens += tokens.length;
  for (const term of new Set(tokens)) {
    index.documentFrequency.set(term, (index.documentFrequency.get(term) ?? 0) + 1);
  }
}
function rankingIndex(entries, mode) {
  const previous = rankingIndexes.get(entries)?.get(mode) ?? rankingShapeCache.get(rankingShape(entries, mode));
  if (previous !== void 0) return previous;
  const index = {
    tokensBySeq: /* @__PURE__ */ new Map(),
    documentFrequency: /* @__PURE__ */ new Map(),
    tokenCountBySeq: /* @__PURE__ */ new Map(),
    totalTokens: 0
  };
  for (const entry of entries) addRankingEntry(index, entry, mode);
  const modes = rankingIndexes.get(entries) ?? /* @__PURE__ */ new Map();
  modes.set(mode, index);
  rankingIndexes.set(entries, modes);
  rankingShapeCache.set(rankingShape(entries, mode), index);
  if (rankingShapeCache.size > 128) rankingShapeCache.delete(rankingShapeCache.keys().next().value);
  return index;
}
function rankRecallEntries(entries, query, mode = "hybrid") {
  const normalized2 = normalizeQuery(query);
  if (!normalized2) return [...entries];
  const regex = recallRegexFromQuery(normalized2);
  const corpusOf = (entry) => corpusForMode(entry, mode);
  if (regex !== void 0) return entries.filter((entry) => {
    regex.lastIndex = 0;
    return regex.test(corpusOf(entry));
  });
  const terms = [...new Set(termsOf(normalized2))];
  if (terms.length === 0) return [];
  const index = rankingIndex(entries, mode);
  const averageLength = entries.length === 0 ? 1 : index.totalTokens / entries.length;
  const scored = entries.map((entry, entryIndex) => {
    const corpus = corpusOf(entry);
    const tokens = index.tokensBySeq.get(entry.seq) ?? [];
    const counts = /* @__PURE__ */ new Map();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const score = terms.reduce((total, term) => {
      const frequency = counts.get(term) ?? 0;
      if (frequency === 0) return total;
      const df = index.documentFrequency.get(term) ?? 0;
      const idf = Math.log(1 + (entries.length - df + 0.5) / (df + 0.5));
      const lengthNorm = 1 + 0.75 * ((index.tokenCountBySeq.get(entry.seq) ?? tokens.length) / Math.max(1, averageLength) - 1);
      return total + idf * (frequency * 2.2 / (frequency + 1.2 * lengthNorm));
    }, 0) + (corpus.toLocaleLowerCase().includes(normalized2.toLocaleLowerCase()) ? 1 : 0);
    return { entry, score, index: entryIndex };
  });
  return scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.entry);
}
var touchedFilesOf = (entries) => {
  const files = /* @__PURE__ */ new Map();
  for (const entry of entries) for (const operation of entry.fileOperations) {
    const refs2 = files.get(operation.path) ?? [];
    const existing = refs2.find((ref) => ref.seq === entry.seq);
    if (existing === void 0) refs2.push({ seq: entry.seq, tools: /* @__PURE__ */ new Set([operation.tool]) });
    else existing.tools.add(operation.tool);
    files.set(operation.path, refs2);
  }
  return [...files.entries()].map(([path, refs2]) => ({
    path,
    refs: refs2.map((ref) => ({ seq: ref.seq, tools: [...ref.tools] }))
  }));
};
var formatTouched = (entries, params) => {
  const files = touchedFilesOf(entries);
  if (files.length === 0) return { text: "No touched files found.", total: 0, page: 1, totalPages: 1, entrySeqs: [] };
  const requestedLimit = params.limit;
  const pageSize = typeof requestedLimit === "number" && Number.isSafeInteger(requestedLimit) && requestedLimit > 0 ? Math.min(MAX_RESULT_ENTRIES, requestedLimit) : PAGE_SIZE;
  const explicitOffset = typeof params.offset === "number" && Number.isSafeInteger(params.offset) && params.offset >= 0 ? params.offset : void 0;
  const requestedPage = params.page;
  const page = explicitOffset === void 0 ? typeof requestedPage === "number" && Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1 : Math.floor(explicitOffset / pageSize) + 1;
  const offset = explicitOffset ?? (page - 1) * pageSize;
  const totalPages = Math.max(1, Math.ceil(files.length / pageSize));
  const visible = files.slice(offset, offset + pageSize);
  const lines = visible.map((file) => {
    const refs2 = file.refs.map((ref) => `#${ref.seq} (${ref.tools.join(", ")})`).join(", ");
    return `- ${file.path} \u2014 ${refs2}`;
  });
  const nextPage2 = offset + pageSize < files.length ? `
--- Use page:${page + 1} limit:${pageSize} or offset:${offset + pageSize} limit:${pageSize} for more files ---` : "";
  const entrySeqs = [...new Set(visible.flatMap((file) => file.refs.map((ref) => ref.seq)))];
  return {
    text: `Page ${page}/${totalPages} (${files.length} total files)

${lines.join("\n") || "No touched files on this page."}${nextPage2}`,
    total: files.length,
    page,
    totalPages,
    entrySeqs
  };
};
function resultPage(params) {
  const explicitOffset = Number.isFinite(params.offset) ? Math.max(0, Math.floor(params.offset)) : void 0;
  const pageSize = Number.isFinite(params.limit) ? Math.min(MAX_RESULT_ENTRIES, Math.max(1, Math.floor(params.limit))) : PAGE_SIZE;
  const requestedPage = params.page;
  const page = explicitOffset === void 0 ? typeof requestedPage === "number" && Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1 : Math.floor(explicitOffset / pageSize) + 1;
  return { page, pageSize, offset: explicitOffset ?? (page - 1) * pageSize };
}
function recallToolRange(session, params, start, end) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    return { text: "Invalid recall range. Use #A-B with safe integers 0 <= A <= B.", entries: [], total: 0, page: 1, totalPages: 1 };
  }
  const { page, offset, pageSize } = resultPage(params);
  const allowed = params.scope === "all" || session.lineageSeqs === void 0 ? void 0 : new Set(session.lineageSeqs);
  const entries = [];
  let low = 0, high = session.events.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (session.events[mid].seq < start) low = mid + 1;
    else high = mid;
  }
  let total = 0;
  for (let index = low; index < session.events.length; index++) {
    const event = session.events[index];
    if (event.seq > end) break;
    if (!Number.isSafeInteger(event.seq) || allowed && !allowed.has(event.seq)) continue;
    let message;
    if (event.type !== "tool/result") {
      if (event.type !== void 0 && event.type !== "message" && event.type !== "user/message") continue;
      message = session.deriveEventMessage(event);
      if (message?.role !== "tool" && !message?.content?.some((block) => block.type === "tool-result")) continue;
    }
    total++;
    if (total <= offset || entries.length >= pageSize) continue;
    const entry = buildRecallEntry(session, event, message);
    if (entry !== void 0) entries.push(entry);
  }
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const lines = entries.map(({ seq, message }) => {
    const blocks = message.role === "tool" ? message.content : message.content?.filter((block) => block.type === "tool-result");
    const error = asRecord2(message)?.isError === true || blocks?.some((block) => block.isError);
    const preview = flattenBlocks(blocks, TOOL_RESULT_PREVIEW_CHARS).replace(/\s+/gu, " ").trim();
    return `#${seq} ${error ? "[error] " : ""}${clipRecallUtf8(preview, 400) || "(empty)"}`;
  });
  const scope = params.scope === "all" ? " scope:all" : "";
  const header = `#${start}-${end}: ${total} tool results, page ${page}/${totalPages}. Use #N${scope} for full context.`;
  const cursor = offset % pageSize === 0 ? `page:${page + 1}` : `offset:${offset + pageSize}`;
  const next = offset + pageSize < total ? `
Next: ${cursor} limit:${pageSize}${scope}` : "";
  const text = `${header}
${lines.join("\n") || "No tool results on this page."}${next}`;
  return { text: capRecallOutput(text), entries, total, page, totalPages };
}
function recallSession(session, params = {}) {
  const mode = params.mode ?? "hybrid";
  const query = normalizeQuery(params.query);
  const range = mode === "touched" ? null : /^#(\d+)-(\d+)$/u.exec(query);
  if (range) return recallToolRange(session, params, Number(range[1]), Number(range[2]));
  const memoryScope = params.scope === "all" ? { events: session.events } : session;
  const sourceEntries = /* @__PURE__ */ new Map();
  const memoryResult = recallMemory(memoryScope, query, params, (seq) => {
    if (!sourceEntries.has(seq)) {
      const event = session.events.find((candidate) => candidate.seq === seq);
      sourceEntries.set(seq, event === void 0 ? void 0 : buildRecallEntry(session, event));
    }
    const entry = sourceEntries.get(seq);
    return entry === void 0 ? void 0 : `#${seq}
${entry.expandedText}`;
  });
  if (memoryResult !== void 0) {
    const entries = memoryResult.sourceSeqs.flatMap((seq) => {
      const entry = sourceEntries.get(seq);
      return entry === void 0 ? [] : [entry];
    });
    return { text: memoryResult.text, entries, total: memoryResult.total, page: memoryResult.page, totalPages: memoryResult.totalPages };
  }
  let memoryLedger;
  const appendRelated = (text2, seqs) => {
    if (!session.events.some((event) => event.ignorable === true && (event.type === OM_OBSERVATIONS || event.type === OM_REFLECTIONS || event.type === OM_DROPS))) return text2;
    memoryLedger ??= scopeMemoryLedger(foldMemoryLedger(session.events), memoryScope.lineageSeqs);
    const related = relatedMemory(memoryLedger, new Set(seqs));
    if (!related) return text2;
    const suffix = `

${related}`;
    const bodyBudget = MAX_RECALL_OUTPUT_BYTES - recallUtf8ByteLength(suffix);
    if (recallUtf8ByteLength(text2) <= bodyBudget) return `${text2}${suffix}`;
    const note = "\n\n... (recall response truncated at 50KB; narrow the query or drill into a specific file.)";
    return capRecallOutput(`${clipRecallUtf8(text2, Math.max(0, bodyBudget - recallUtf8ByteLength(note)))}${note}${suffix}`);
  };
  if (mode !== "touched") {
    const exactSeq = parseEntryReference(query);
    const directDrillDown = parseRecallDrillDown(query);
    if (directDrillDown === void 0 && /^#\d+:/u.test(query)) {
      return {
        text: "Invalid recall drill-down syntax. Use #N:path, #N:path:full, #N:path:offset, or #N:path:offset:limit.",
        entries: [],
        total: 0,
        page: 1,
        totalPages: 1
      };
    }
    const directSeq = exactSeq ?? directDrillDown?.seq;
    if (directSeq !== void 0) {
      if (params.scope !== "all" && session.lineageSeqs !== void 0 && !session.lineageSeqs.includes(directSeq)) {
        return { text: `Cannot expand indices outside the selected scope: ${directSeq}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 };
      }
      const event = session.events.find((candidate) => candidate.seq === directSeq);
      const entry = event === void 0 ? void 0 : buildRecallEntry(session, event);
      if (entry === void 0) {
        return { text: `No source event found for seq ${directSeq}.`, entries: [], total: 0, page: 1, totalPages: 1 };
      }
      return {
        text: appendRelated(exactSeq !== void 0 ? capRecallOutput(`#${entry.seq}
${entry.expandedText}`) : renderRecallFileDrillDown(entry.seq, entry.fileOperations, directDrillDown), [entry.seq]),
        entries: [entry],
        total: 1,
        page: 1,
        totalPages: 1
      };
    }
  }
  const allEntries = indexRecallSession(session);
  const allowedSeqs = params.scope === "all" || session.lineageSeqs === void 0 ? void 0 : new Set(session.lineageSeqs);
  const scoped = allowedSeqs === void 0 ? allEntries : allEntries.filter((entry) => allowedSeqs.has(entry.seq));
  if (mode === "touched") {
    const touched = formatTouched(scoped, params);
    const entrySeqs = new Set(touched.entrySeqs);
    const entries = scoped.filter((entry) => entrySeqs.has(entry.seq)).slice(0, MAX_RESULT_ENTRIES);
    return {
      text: capRecallOutput(touched.text),
      entries,
      total: touched.total,
      page: touched.page,
      totalPages: touched.totalPages
    };
  }
  const entryReference = parseEntryReference(query);
  if (entryReference !== void 0) {
    const entry = scoped.find((candidate) => candidate.seq === entryReference);
    if (entry === void 0) {
      return { text: `Cannot expand indices outside the selected scope: ${entryReference}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 };
    }
    return {
      text: appendRelated(capRecallOutput(`#${entry.seq}
${entry.expandedText}`), [entry.seq]),
      entries: [entry],
      total: 1,
      page: 1,
      totalPages: 1
    };
  }
  const drillDown = parseRecallDrillDown(query);
  if (drillDown === void 0 && /^#\d+:/u.test(query)) {
    return {
      text: "Invalid recall drill-down syntax. Use #N:path, #N:path:full, #N:path:offset, or #N:path:offset:limit.",
      entries: [],
      total: 0,
      page: 1,
      totalPages: 1
    };
  }
  if (drillDown !== void 0) {
    const entry = scoped.find((candidate) => candidate.seq === drillDown.seq);
    if (entry === void 0) {
      return { text: `Cannot expand indices outside the selected scope: ${drillDown.seq}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 };
    }
    return {
      text: appendRelated(renderRecallFileDrillDown(entry.seq, entry.fileOperations, drillDown), [entry.seq]),
      entries: [entry],
      total: 1,
      page: 1,
      totalPages: 1
    };
  }
  const candidates = mode === "file" ? scoped.filter((entry) => entry.fileOperations.length > 0) : scoped;
  const ranked = query ? rankRecallEntries(candidates, query, mode) : candidates.slice(-DEFAULT_RECENT);
  const uniqueExpansionTargets = [...new Set(params.expand ?? [])];
  const expansionTargets = uniqueExpansionTargets.slice(0, MAX_EXPANSION_ENTRIES);
  const entriesBySeq = new Map(scoped.map((entry) => [entry.seq, entry]));
  const expanded = expansionTargets.flatMap((seq) => {
    const entry = entriesBySeq.get(seq);
    return entry === void 0 ? [] : [entry];
  });
  const merged = [...new Map([...ranked, ...expanded].map((entry) => [entry.seq, entry])).values()];
  const { page, offset, pageSize } = resultPage(params);
  const totalPages = Math.max(1, Math.ceil(merged.length / pageSize));
  const pagedEntries = merged.slice(offset, offset + pageSize);
  const allPageEntries = [...new Map([...expanded, ...pagedEntries].map((entry) => [entry.seq, entry])).values()];
  const pageEntries = allPageEntries.slice(0, MAX_RESULT_ENTRIES);
  const expandedSeqs = new Set(expanded.map((entry) => entry.seq));
  const expansionNotice = uniqueExpansionTargets.length > MAX_EXPANSION_ENTRIES ? `
--- Only the first ${MAX_EXPANSION_ENTRIES} explicit expansions are shown; narrow expand for the rest. ---` : "";
  const resultNotice = allPageEntries.length > MAX_RESULT_ENTRIES ? `
--- ${allPageEntries.length - MAX_RESULT_ENTRIES} page entries omitted by the ${MAX_RESULT_ENTRIES}-entry response bound; use paging or narrower expand. ---` : "";
  const header = query ? `${merged.length} matches${params.scope === "all" ? " (scope: all)" : ""}` : `Recent session entries${params.scope === "all" ? " (scope: all)" : ""}`;
  const nextPage2 = offset + pageSize < merged.length ? `
--- Use offset:${offset + pageSize} limit:${pageSize} for more results ---` : "";
  const decorated = pageEntries.map((entry) => {
    if (query && entry.fileOperations.length > 0) {
      Object.defineProperty(entry, "fileMatches", {
        configurable: true,
        enumerable: true,
        value: findRecallFileMatches(entry.fileOperations, query),
        writable: false
      });
    }
    return entry;
  });
  const fileNotes = (entry) => {
    if (entry.fileMatches === void 0 || entry.fileMatches.length === 0) return "";
    const visibleMatches = entry.fileMatches.slice(0, MAX_FILE_MATCH_NOTES);
    const omitted = entry.fileMatches.length - visibleMatches.length;
    return `
[file matches]
${visibleMatches.map((match) => `- ${match.path} (${match.tool}, ${match.lineCount} matching lines)${match.snippet === void 0 ? "" : `
  ${match.snippet}`}`).join("\n")}${omitted > 0 ? `
- ... ${omitted} more file matches omitted; narrow the query.` : ""}`;
  };
  const transcriptNotes = (entry) => {
    if (!query || mode === "file" || expandedSeqs.has(entry.seq)) return "";
    const transcript = transcriptCorpora.get(entry);
    const snippets = transcript === void 0 ? [] : recallTranscriptSnippets(transcript, entry.text, query);
    return snippets.length === 0 ? "" : `
[transcript matches; partial excerpts, use #${entry.seq} or expand for full context]
${snippets.join("\n[\u2026]\n")}`;
  };
  const text = capRecallOutput(`${header}

${decorated.map((entry) => `#${entry.seq}
${expandedSeqs.has(entry.seq) ? entry.expandedText : entry.text}${transcriptNotes(entry)}${fileNotes(entry)}`).join("\n\n") || "No matching session entries."}${nextPage2}${expansionNotice}${resultNotice}`);
  return { text: appendRelated(text, decorated.map((entry) => entry.seq)), entries: decorated, total: merged.length, page, totalPages };
}
var recallParameters = {
  query: { type: "string", description: "Plain keyword search; punctuation does not select regex. Use /pattern/i for regex. Search pages contain partial excerpts: #N or expand restores full context. #A-B lists tool results (page/limit). #N:path drills file content with :full or :offset:limit. OM: use a 12-character memory ID, om:<ID>, om:list, or om:status." },
  expand: { type: "array", items: { type: "integer" }, description: "Durable seq numbers to expand." },
  page: { type: "integer", description: "1-based result page." },
  offset: { type: "integer", description: "Zero-based result offset." },
  limit: { type: "integer", description: "Maximum results after offset." },
  scope: { type: "string", enum: ["lineage", "all"], description: "Search active lineage or all available session events." },
  mode: { type: "string", enum: ["hybrid", "file", "touched"], description: "Search transcript + file content, file content only, or aggregate touched files." }
};
var recallOutputSpec = {
  type: "object",
  additionalProperties: false,
  properties: {
    text: { type: "string", required: true, description: "Rendered recall response (UTF-8, size-capped)." }
  }
};
var recallQueryFromUnknown = (value) => {
  const record2 = asRecord2(value);
  if (record2 === void 0) return {};
  const positiveInteger = (candidate) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate > 0 ? candidate : void 0;
  const nonNegativeInteger2 = (candidate) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 ? candidate : void 0;
  const expand = Array.isArray(record2.expand) ? record2.expand.slice(0, MAX_EXPANSION_ENTRIES + 1).filter((candidate) => typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0) : void 0;
  const page = positiveInteger(record2.page);
  const offset = nonNegativeInteger2(record2.offset);
  const limit = positiveInteger(record2.limit);
  const scope = record2.scope === "lineage" || record2.scope === "all" ? record2.scope : void 0;
  const mode = record2.mode === "hybrid" || record2.mode === "file" || record2.mode === "touched" ? record2.mode : void 0;
  return {
    ...typeof record2.query === "string" ? { query: record2.query } : {},
    ...expand === void 0 ? {} : { expand },
    ...page === void 0 ? {} : { page },
    ...offset === void 0 ? {} : { offset },
    ...limit === void 0 ? {} : { limit },
    ...scope === void 0 ? {} : { scope },
    ...mode === void 0 ? {} : { mode }
  };
};
function createRecallTool(getSession) {
  return {
    name: "recall",
    description: "Search durable session history and recover compacted context, file operations, and earlier tool results.",
    parameters: recallParameters,
    output: {
      schema: recallOutputSpec,
      render: (_args, value) => {
        const rendered = asRecord2(value)?.text;
        return [{ type: "text", text: typeof rendered === "string" ? rendered : String(value) }];
      }
    },
    async execute(args, exec) {
      const session = getSession(exec);
      if (session === void 0) return { text: "No session is available for recall." };
      const result = recallSession(session, recallQueryFromUnknown(args));
      return { text: result.text };
    }
  };
}
function adaptRecallSession(session) {
  if (typeof session !== "object" || session === null) return void 0;
  const candidate = session;
  if (candidate.snapshotEvents === void 0 && !Array.isArray(candidate.events)) return void 0;
  return {
    events: readSessionEvents(candidate),
    deriveEventMessage: (event) => deriveSessionMessage(candidate, event),
    ...typeof candidate.id === "string" ? { sessionId: candidate.id } : {},
    ...Array.isArray(candidate.lineageSeqs) ? { lineageSeqs: candidate.lineageSeqs } : {}
  };
}

// src/recall-tool.ts
import { defineTool } from "@deepseek-ai/dsh-tools";
function registerRecallTool(registry, getSession) {
  return registry.register(defineTool(createRecallTool(getSession)));
}

// src/om/limits.ts
var MEMORY_NUMBER_LIMITS = {
  observeAfterTokens: { min: 1, max: 1e6, initial: 8192 },
  reflectAfterTokens: { min: 1, max: 1e6, initial: 32768 },
  chunkMaxTokens: { min: 256, max: 131072, initial: 16384 },
  projectionMaxTokens: { min: 128, max: 65536, initial: 2048 },
  poolMaxTokens: { min: 256, max: 1e6, initial: 16384 },
  timeoutMs: { min: 100, max: 12e4, initial: 3e4 },
  retryDelayMs: { min: 0, max: 36e5, initial: 3e4 },
  maxBatchesPerRun: { min: 1, max: 8, initial: 2 }
};
var MEMORY_MODEL_OUTPUT = { min: 1, max: 65536, initial: 2048 };
var MEMORY_MAX_FALLBACKS = 4;
var MEMORY_NUMBER_KEYS = Object.keys(MEMORY_NUMBER_LIMITS);
var MEMORY_NUMBER_DEFAULTS = Object.fromEntries(
  MEMORY_NUMBER_KEYS.map((key) => [key, MEMORY_NUMBER_LIMITS[key].initial])
);

// src/om/config.ts
import z from "@deepseek-ai/schemastery";
var numberSchema = ({ min, max }) => z.number().step(1).min(min).max(max);
var modelSchema = z.object({ provider: z.string().required(), model: z.string().required(), maxTokens: numberSchema(MEMORY_MODEL_OUTPUT) });
var optionalModelSchema = z.union([z.const(null), modelSchema]).default(null);
var memoryObjectSchema = z.object({
  enabled: z.boolean(),
  model: optionalModelSchema,
  observerModel: optionalModelSchema,
  reflectorModel: optionalModelSchema,
  dropperModel: optionalModelSchema,
  fallbackModels: z.array(modelSchema),
  observeAfterTokens: numberSchema(MEMORY_NUMBER_LIMITS.observeAfterTokens),
  reflectAfterTokens: numberSchema(MEMORY_NUMBER_LIMITS.reflectAfterTokens),
  chunkMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.chunkMaxTokens),
  projectionMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.projectionMaxTokens),
  poolMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.poolMaxTokens),
  timeoutMs: numberSchema(MEMORY_NUMBER_LIMITS.timeoutMs),
  retryDelayMs: numberSchema(MEMORY_NUMBER_LIMITS.retryDelayMs),
  maxBatchesPerRun: numberSchema(MEMORY_NUMBER_LIMITS.maxBatchesPerRun),
  subagents: z.boolean()
});
var MemoryConfigSchema = z.union([z.const(null), memoryObjectSchema]).default(null);
function resolveMemoryConfig(config = {}) {
  if (config === null) config = {};
  if (typeof config !== "object" || config === null || Array.isArray(config)) throw new Error("memory must be an object");
  const allowed = new Set(Object.keys(memoryObjectSchema.dict));
  for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error(`unknown memory setting: ${key}`);
  const integer = (name2, value, fallback, min, max) => {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error(`memory.${name2} must be an integer between ${min} and ${max}`);
    return result;
  };
  const setting = (key) => {
    const { initial, min, max } = MEMORY_NUMBER_LIMITS[key];
    return integer(key, config[key], initial, min, max);
  };
  const boolean = (name2, value, fallback) => {
    if (value !== void 0 && typeof value !== "boolean") throw new Error(`memory.${name2} must be a boolean`);
    return value ?? fallback;
  };
  const route = (value) => {
    if (typeof value !== "object" || value === null || Array.isArray(value) || Object.keys(value).some((key) => !["provider", "model", "maxTokens"].includes(key))) throw new Error("memory model must contain only provider, model and maxTokens");
    if (typeof value.provider !== "string" || !value.provider.trim() || value.provider.trim().length > 256 || typeof value.model !== "string" || !value.model.trim() || value.model.trim().length > 256) throw new Error("memory model provider and model must be non-empty identifiers of at most 256 characters");
    return Object.freeze({ provider: value.provider.trim(), model: value.model.trim(), maxTokens: integer("model.maxTokens", value.maxTokens, MEMORY_MODEL_OUTPUT.initial, MEMORY_MODEL_OUTPUT.min, MEMORY_MODEL_OUTPUT.max) });
  };
  if (config.fallbackModels !== void 0 && (!Array.isArray(config.fallbackModels) || config.fallbackModels.length > MEMORY_MAX_FALLBACKS)) throw new Error("memory.fallbackModels must contain at most four models");
  const shared = config.model == null ? [] : [route(config.model)];
  const fallbacks = (config.fallbackModels ?? []).map(route);
  const models = Object.fromEntries(["observer", "reflector", "dropper"].map((stage) => {
    const primary = config[`${stage}Model`];
    const candidates = [...primary == null ? [] : [route(primary)], ...shared, ...fallbacks];
    const seen = /* @__PURE__ */ new Set();
    const unique = candidates.filter((model) => {
      const key = `${model.provider}\0${model.model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [stage, Object.freeze(unique)];
  }));
  const enabled = boolean("enabled", config.enabled, false);
  if (enabled && models.observer.length === 0) throw new Error("enabled memory requires an explicit model or observerModel");
  return Object.freeze({
    enabled,
    models: Object.freeze(models),
    observeAfterTokens: setting("observeAfterTokens"),
    reflectAfterTokens: setting("reflectAfterTokens"),
    chunkMaxTokens: setting("chunkMaxTokens"),
    projectionMaxTokens: setting("projectionMaxTokens"),
    poolMaxTokens: setting("poolMaxTokens"),
    timeoutMs: setting("timeoutMs"),
    retryDelayMs: setting("retryDelayMs"),
    maxBatchesPerRun: setting("maxBatchesPerRun"),
    subagents: boolean("subagents", config.subagents, false)
  });
}

// src/om/settings.ts
var defaults = {
  enabled: false,
  model: null,
  observerModel: null,
  reflectorModel: null,
  dropperModel: null,
  fallbackModels: [],
  subagents: false,
  ...MEMORY_NUMBER_DEFAULTS
};
var keys = Object.keys(defaults);
var modelKeys = ["model", "observerModel", "reflectorModel", "dropperModel"];
function normalizeMemorySettings(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("memory settings must be a JSON object");
  const raw = value;
  if (Object.keys(raw).length !== keys.length || keys.some((key) => !Object.hasOwn(raw, key)) || Object.keys(raw).some((key) => !keys.includes(key))) throw new Error(`memory settings must contain only ${keys.join(", ")}`);
  for (const key of keys) {
    if (modelKeys.includes(key) || key === "fallbackModels") continue;
    const expected = key === "enabled" || key === "subagents" ? "boolean" : "number";
    if (typeof raw[key] !== expected) throw new Error(`memory.${key} must be a ${expected}`);
  }
  const model = (input) => {
    if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("memory model must be a provider/model/maxTokens object");
    const route = input;
    if (!Object.hasOwn(route, "provider") || !Object.hasOwn(route, "model") || Object.keys(route).some((key) => !["provider", "model", "maxTokens"].includes(key)) || Object.hasOwn(route, "maxTokens") && typeof route.maxTokens !== "number") {
      throw new Error("memory model must contain only provider, model and optional maxTokens");
    }
    const resolved = resolveMemoryConfig({ model: route });
    return resolved.models.observer[0];
  };
  const routes = Object.fromEntries(modelKeys.map((key) => [key, raw[key] === null ? null : model(raw[key])]));
  if (!Array.isArray(raw.fallbackModels) || raw.fallbackModels.length > MEMORY_MAX_FALLBACKS) throw new Error("memory.fallbackModels must contain at most four models");
  const fallbackModels = Object.freeze(raw.fallbackModels.map(model));
  const result = { ...raw, ...routes, fallbackModels };
  resolveMemorySettings(result);
  return Object.freeze(result);
}
var DEFAULT_MEMORY_SETTINGS = normalizeMemorySettings(defaults);
function resolveMemorySettings(settings) {
  return resolveMemoryConfig({ ...settings, fallbackModels: [...settings.fallbackModels] });
}

// src/tools-plugin.ts
var name = "blackhole-tools";
var inject = ["tools", "compaction"];
function recallSessionFromExec(exec) {
  const candidate = exec;
  return adaptRecallSession(candidate?.agent?.session);
}
function apply(ctx) {
  const host = ctx;
  host.effect(function* () {
    let disposeRecall;
    const controller = host.compaction.modeController;
    const inherited = host.compaction.defaultMemorySettings ?? { ...DEFAULT_MEMORY_SETTINGS, enabled: host.compaction.memoryEnabled === true };
    const update = (mode, memory) => {
      if (mode === "native" && !(memory ?? inherited).enabled) {
        disposeRecall?.();
        disposeRecall = void 0;
      } else if (disposeRecall === void 0) {
        disposeRecall = registerRecallTool(host.tools, recallSessionFromExec) ?? (() => {
        });
      }
    };
    let unsubscribeMode;
    let unsubscribeMemory;
    try {
      unsubscribeMode = controller.subscribe((mode) => update(mode, controller.getMemorySettings()));
      unsubscribeMemory = controller.subscribeMemory((memory) => update(controller.getMode(), memory));
    } catch (error) {
      unsubscribeMode?.();
      unsubscribeMemory?.();
      disposeRecall?.();
      throw error;
    }
    yield () => {
      unsubscribeMode?.();
      unsubscribeMemory?.();
      disposeRecall?.();
    };
  }, "dsh-blackhole recall tool");
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=tools-plugin.js.map
