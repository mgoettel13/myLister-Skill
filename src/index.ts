/**
 * MyLister.dev Skill - OpenClaw integration for MyLister.dev task management
 *
 * Supports natural language commands:
 * - "Add 'call Notary' to my today list"
 * - "Create a new list called 'Projects'"
 * - "Delete my old list"
 * - "Get all priority items"
 * - "Mark item 123 as done"
 * - "Remove item 456"
 * - "Update item 789 to 'new title'"
 * - "Move item 123 to my work list"
 * - "Add note to item 123: remember to call back"
 */

import { realpathSync, writeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import nodeFetch, { FormData, fileFrom } from 'node-fetch';
import { configuredApiKey, configuredBaseUrl, environmentFor, initialConfiguration, saveEnvironment, trustedBaseUrl, validateBaseUrl } from './configuration.js';
import type { ApiEnvironment } from './configuration.js';
import { createSkillFetch } from './encrypted-client.js';
import { loadIdentity, loadOrCreateIdentity } from './identity.js';
import { INTEGRATION_LOCKED, SELECTED_HELP, integrationStatus, isIntegrationKey, selectedCommand } from './integration.js';
import { PAIRED_LOCKED, skillStatus } from './skill-pairing.js';
import { connectInTerminal, pairInTerminal, forgetInTerminal, updateInTerminal } from './pairing-terminal.js';
import { windowsStatus, windowsSelectedCommand } from './windows-pairing.js';

const skillHelp = `MyLister | Reusable API key (staging preview)
Usage: node dist/index.js <command>

Use synthetic accounts and tasks only. Keep local test keys local.
Keep the key out of chat and commands. No pairing or passkey is needed.

When enabled, use a staging-issued key with the default staging API.
Set LISTER_ENVIRONMENT=staging and choose one method.
  Host secret     Save the key once in LISTER_STAGING_API_KEY.
  Windows         Follow README.md to configure private Windows storage first.
                  Run "connect skill" in a private local terminal and paste when prompted.
                  Without storage, this only checks the key once.
                  To change a saved Windows task key, run "update skill" and paste the new key once.

Restart the Skill. Run "show connection status" to check access without reading tasks.
  show selected tasks     Read decrypted tasks on the chosen lists
  show my priorities      Read priority tasks when allowed
  show selected tasks for list 2     Use the number under “List numbers and IDs” for this key
  show my priorities for list 2      Use the same number for priorities
  add selected task: Buy milk     Add to a single approved list when allowed
  retry selected task <reference>: Buy milk     Retry an unconfirmed add with the exact original text

Use "forget skill" to remove a saved Windows copy. Revoke in MyLister to stop all copies.
See SKILL.md for multiple lists, completion and existing account connections.`;
const isHelp = (input: string) => /^(?:help(?: skill)?|--help|-h)$/i.test(input.trim());
function invokedDirectly(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  const current = fileURLToPath(import.meta.url);
  if (entry === current) return true;
  // A workspace can link to the installed package. Node resolves the module but keeps argv linked.
  try { return realpathSync(entry) === current; }
  catch { return false; }
}
const cliInput = invokedDirectly() ? process.argv.slice(2).join(' ') : undefined;
// Help must work before configuration, even if a previous installation left invalid settings.
if (cliInput !== undefined && (!cliInput || isHelp(cliInput))) {
  writeSync(1, skillHelp + '\n');
  process.exit(cliInput ? 0 : 1);
}

const fetch = createSkillFetch(nodeFetch);
const initial = initialConfiguration();

// ─── Configuration ───────────────────────────────────────────────────────────
const CONFIG = {
  baseUrl: initial.baseUrl,
  apiKey: initial.apiKey,
  defaultListName: 'Quick Takes',
};

type ContactDirectory = Record<string, string>;

interface RecipientResolution {
  toEmail?: string;
  error?: string;
}

// ─── Types ───────────────────────────────────────────────────────────────────
type Intent = 'add_item' | 'get_items' | 'get_priority' | 'mark_done' |
              'remove_item' | 'update_item' | 'move_item' | 'add_note' |
              'update_note' | 'delete_note' | 'archive_list' | 'unarchive_list' |
              'export_list' | 'export_priority' | 'email_list' | 'email_priority' |
              'create_list' | 'delete_list' | 'search' | 'list_summary' |
              'share_list' | 'list_users' | 'remove_list_user' | 'update_list_user' |
              'reorder_lists' | 'reorder_items' | 'move_completed' |
               'update_list' | 'get_list' | 'get_item' |
              'add_item_comment' | 'get_item_comments' | 'update_item_comment' | 'delete_item_comment' |
              'add_note_comment' | 'get_note_comments' | 'update_note_comment' | 'delete_note_comment' |
              'export_item' | 'email_item' | 'reorder_notes' |
              'upload_attachment' | 'delete_attachment' | 'delete_item_image' |
              'upload_image' | 'upload_voice' | 'file_url' | 'api_health' | 'api_version' |
              'set_api_environment' | 'set_api_key' | 'setup_encryption' | 'connection_status' |
              'unknown';

interface ParsedIntent {
  intent: Intent;
  entities: {
    itemText?: string;
    listName?: string;
    targetListName?: string;
    itemId?: string;
    noteId?: string;
    commentId?: string;
    priority?: boolean;
    note?: string;
    noteStatus?: 'new' | 'complete';
    archived?: boolean;
    format?: 'json' | 'html';
    theme?: 'light' | 'dark';
    email?: string;
    includeArchived?: boolean;
    userId?: string;
    permission?: 'read' | 'edit' | 'admin';
    searchQuery?: string;
    searchLimit?: number;
    includeNotes?: boolean;
    listIds?: string[];
    itemIds?: string[];
    noteIds?: string[];
    attachmentId?: string;
    filePath?: string;
    fileKey?: string;
    expiresIn?: number;
    duration?: number;
    transcribe?: boolean;
    forceDelete?: boolean;
    description?: string;
    listType?: 'standard' | 'notebook' | 'project';
    reminder?: any;
    notes?: string[];
    comments?: string[];
    project?: {
      startDate?: string;
      endDate?: string;
      durationMinutes?: number;
      assignedTo?: string;
    };
    apiEnvironment?: ApiEnvironment;
    apiBaseUrl?: string;
    apiKey?: string;
  };
}

interface ListerResponse {
  success: boolean;
  message: string;
  data?: any;
}

interface ParsedApiResponse {
  ok: boolean;
  status: number;
  data: any;
  error?: string;
  nextCursor?: string | null;
}

interface CandidateRecipient {
  email: string;
  nameHints: string[];
}

function normalizeContactValue(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^(?:"|')|(?:"|')$/g, '')
    .replace(/[,\s]+$/g, '')
    .replace(/\s+/g, ' ');
}

function parseContactDirectory(): ContactDirectory {
  const raw = process.env.LISTER_CONTACTS;
  if (!raw) return {};

  try {
    const parsed = JSON.parse(raw);
    const directory: ContactDirectory = {};

    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (!entry || typeof entry !== 'object') continue;
        const email = typeof (entry as any).email === 'string' ? (entry as any).email.trim() : '';
        if (!isEmailAddress(email)) continue;

        const aliases: string[] = [];
        const primaryAlias = typeof (entry as any).name === 'string' ? (entry as any).name : '';
        if (primaryAlias) aliases.push(primaryAlias);
        if (typeof (entry as any).alias === 'string') aliases.push((entry as any).alias);

        const listAliases = Array.isArray((entry as any).aliases) ? (entry as any).aliases : [];
        if (Array.isArray(listAliases)) {
          aliases.push(...listAliases.filter((a: any) => typeof a === 'string'));
        }

        for (const alias of aliases) {
          directory[normalizeContactValue(alias)] = email;
        }
      }
      return directory;
    }

    if (parsed && typeof parsed === 'object') {
      for (const [alias, email] of Object.entries(parsed)) {
        if (typeof email === 'string' && isEmailAddress(email)) {
          directory[normalizeContactValue(alias)] = email;
        }
      }
      return directory;
    }
  } catch {
    // Ignore invalid JSON for backward compatibility.
  }

  return {};
}

function resolveAliasRecipient(toInput: string): string | undefined {
  return CONTACT_DIRECTORY[normalizeContactValue(toInput)];
}

function getUserEmail(user: any): string | undefined {
  if (!user || typeof user !== 'object') return undefined;
  const candidates = [user.userId, user.email, user.id];
  for (const value of candidates) {
    if (typeof value === 'string' && isEmailAddress(value)) {
      return value.trim();
    }
  }
  return undefined;
}

function getUserNameHints(user: any): string[] {
  const rawCandidates: any[] = [];
  const push = (value: any) => {
    if (typeof value === 'string') rawCandidates.push(value);
    else if (Array.isArray(value)) rawCandidates.push(...value.filter((entry: any) => typeof entry === 'string'));
  };

  push(user.name);
  push(user.fullName);
  push(user.firstName);
  push(user.lastName);
  push(user.displayName);
  push(user.username);
  push(user.nickname);
  push(user.nickName);
  push(user.alias);
  push(user.profile?.name);
  push(user.profile?.fullName);
  push(user.profile?.displayName);
  push(user.profile?.nickname);
  push(user.profile?.nickName);
  push(user.profile?.alias);
  push(user.aliases);

  const cleaned = rawCandidates
    .filter(Boolean)
    .map((value) => normalizeContactValue(String(value)))
    .filter(Boolean);
  return [...new Set(cleaned)];
}

function formatRecipientLabel(match: CandidateRecipient): string {
  const name = match.nameHints[0];
  return name ? `${name} (${match.email})` : match.email;
}

function isEmailAddress(value: string): boolean {
  return /^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(value);
}

async function resolveRecipientInput(
  recipient: string | undefined,
  client: ListerClient,
): Promise<RecipientResolution> {
  if (!recipient) return {};

  const normalizedRecipient = normalizeContactValue(recipient);
  if (!normalizedRecipient) return {};
  if (['me', 'myself', 'my email'].includes(normalizedRecipient)) return {};
  if (isEmailAddress(normalizedRecipient)) {
    return { toEmail: normalizedRecipient };
  }

  const aliasEmail = resolveAliasRecipient(normalizedRecipient);
  if (aliasEmail) return { toEmail: aliasEmail };

  const contacts = await client.findContacts(normalizedRecipient);
  if (!contacts.success) {
    return { error: '❌ I could not safely read the contact directory. Check encrypted access or use a full email address.' };
  }
  if (Array.isArray(contacts.data) && contacts.data.length) {
    const matches = contacts.data.filter((contact: any) => typeof contact.email === 'string' && isEmailAddress(contact.email));
    const exact = matches.filter((contact: any) => [contact.name, contact.initials, contact.companyName, contact.email]
      .some((value: unknown) => typeof value === 'string' && normalizeContactValue(value) === normalizedRecipient));
    const selected = exact.length ? exact : matches;
    if (!selected.length) {
      return { error: `❌ "${recipient}" has no usable contact email. Specify an email address.` };
    }
    if (selected.length !== 1) {
      return { error: `❌ "${recipient}" matches multiple contacts. Specify the full name or email address.` };
    }
    return { toEmail: normalizeContactValue(selected[0].email) };
  }

  const listsResponse = await client.getLists();
  if (!listsResponse.success || !Array.isArray(listsResponse.data)) {
    return {
      error: '❌ I found a contact name, but could not load your MyLister users to resolve it. Use an email address instead.',
    };
  }

  const listIds = listsResponse.data
    .map((list: any) => (typeof list?.id === 'string' ? list.id : undefined))
    .filter((listId): listId is string => Boolean(listId));

  const recipientsByEmail = new Map<string, CandidateRecipient>();
  const userResults = await Promise.all(listIds.map((listId) => client.getListUsers(listId)));
  if (userResults.some(result => !result.success || !Array.isArray(result.data))) {
    return { error: '❌ The user directory is incomplete, so I cannot safely choose this recipient. Use a full email address.' };
  }
  for (const userResult of userResults) {
    if (!userResult.success || !Array.isArray(userResult.data)) continue;

    for (const candidate of userResult.data) {
      const email = getUserEmail(candidate);
      if (!email || !isEmailAddress(email)) continue;

      const normalizedEmail = normalizeContactValue(email);
      const existing = recipientsByEmail.get(normalizedEmail) ?? {
        email: normalizedEmail,
        nameHints: [],
      };
      recipientsByEmail.set(normalizedEmail, {
        email: existing.email,
        nameHints: [...new Set([...existing.nameHints, ...getUserNameHints(candidate), normalizedEmail])],
      });
    }
  }

  const exact: CandidateRecipient[] = [];
  const partial: CandidateRecipient[] = [];

  for (const recipient of recipientsByEmail.values()) {
    const haystack = [...recipient.nameHints, recipient.email];
    let matchType: 'exact' | 'partial' | undefined;

    for (const token of haystack) {
      const tokenMatch = contactMatchType(token, normalizedRecipient);
      if (tokenMatch === 'exact') {
        matchType = 'exact';
        break;
      }
      if (tokenMatch === 'partial' && matchType !== 'exact') {
        matchType = 'partial';
      }
    }

    if (matchType === 'exact') exact.push(recipient);
    else if (matchType === 'partial') partial.push(recipient);
  }

  const candidates = exact.length > 0 ? exact : partial;
  if (!candidates.length) {
    return {
      error: `❌ I couldn't find a contact match for "${recipient}". Use a full email or add it to LISTER_CONTACTS.`,
    };
  }

  const unique = Array.from(new Map(candidates.map((entry) => [entry.email, entry])).values());
  if (unique.length > 1) {
    const suggestions = unique.map(formatRecipientLabel).join(', ');
    return {
      error: `❌ "${recipient}" matches multiple contacts. Be specific: ${suggestions}`,
    };
  }

  return { toEmail: unique[0].email };
}

function extractRecipientInput(input: string): string | undefined {
  const match = input.match(/\bto\s+(.+?)(?=\s+theme\s+(?:light|dark)\b|$)/i);
  if (!match) return undefined;
  return normalizeContactValue(match[1]);
}

function contactMatchType(candidate: string, target: string): 'exact' | 'partial' | undefined {
  if (!candidate || !target) return undefined;
  if (candidate === target) return 'exact';
  if (target.length >= 3 && (candidate.includes(target) || target.includes(candidate))) return 'partial';
  return undefined;
}

const CONTACT_DIRECTORY = parseContactDirectory();

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeListName(value?: string): string | undefined {
  if (!value) return undefined;
  const normalized = value
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || undefined;
}

function normalizeBaseUrl(value: string): string {
  return validateBaseUrl(value);
}

function resolveRuntimeApiEnvironment(baseUrl: string): ApiEnvironment {
  return environmentFor(baseUrl);
}

function parseApiEnvironmentValue(value: string): ApiEnvironment | undefined {
  const normalized = value.toLowerCase().trim();
  if (normalized === 'prod' || normalized === 'production' || normalized === 'live') {
    return 'production';
  }
  if (normalized === 'stage' || normalized === 'staging' || normalized === 'stg') {
    return 'staging';
  }
  return undefined;
}

function extractListName(input: string, verbs: string[] = []): string | undefined {
  const verbPattern = verbs.length ? `(?:${verbs.map(escapeRegExp).join('|')})\\s+` : '';
  const pattern = new RegExp(`^\\s*${verbPattern}(?:my\\s+)?(.+?)\\s+list(?:\\b|$)`, 'i');
  return normalizeListName(input.match(pattern)?.[1]);
}

function extractQuotedText(input: string): string | undefined {
  const doubleQuoted = input.match(/"([^"]+)"/);
  if (doubleQuoted) return doubleQuoted[1];
  const singleQuoted = input.match(/'([^']+)'/);
  return singleQuoted ? singleQuoted[1] : undefined;
}

function parseSimpleReminder(input: string): any | undefined {
  const lower = input.toLowerCase();
  const match = input.match(/\b(?:remind(?:er)?|remind me)\s+(?:at|on|for)?\s*(.+)$/i);
  if (!match && !/\bremind(?:er)?\b/.test(lower)) return undefined;

  const now = new Date();
  let remindAt: Date | undefined;
  const timeMatch = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/);
  const applyTime = (date: Date) => {
    if (!timeMatch) return date;
    let hours = Number(timeMatch[1]);
    const minutes = Number(timeMatch[2] ?? 0);
    const meridiem = timeMatch[3];
    if (meridiem === 'pm' && hours < 12) hours += 12;
    if (meridiem === 'am' && hours === 12) hours = 0;
    date.setHours(hours, minutes, 0, 0);
    return date;
  };

  if (/\btomorrow\b/.test(lower)) {
    remindAt = new Date(now);
    remindAt.setDate(remindAt.getDate() + 1);
    remindAt = applyTime(remindAt);
  } else if (/\btoday\b/.test(lower)) {
    remindAt = applyTime(new Date(now));
  } else if (match) {
    const parsed = new Date(match[1]);
    if (!Number.isNaN(parsed.getTime())) remindAt = parsed;
  }

  return remindAt ? { remindAt: remindAt.toISOString() } : undefined;
}

function extractTrailingQuotedValues(input: string, labels: string[]): string[] | undefined {
  const values: string[] = [];
  const labelPattern = labels.map(escapeRegExp).join('|');
  const pattern = new RegExp(`\\b(?:with\\s+)?(?:${labelPattern})\\s*:?\\s*"([^"]+)"`, 'gi');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input))) {
    values.push(match[1]);
  }
  return values.length ? values : undefined;
}

function parseProjectData(input: string): ParsedIntent['entities']['project'] {
  const project: NonNullable<ParsedIntent['entities']['project']> = {};
  const startDate = input.match(/\bstart(?:s|ing)?\s+(?:on\s+)?(\d{4}-\d{2}-\d{2})/i)?.[1];
  const endDate = input.match(/\bend(?:s|ing)?\s+(?:on\s+)?(\d{4}-\d{2}-\d{2})/i)?.[1] ??
    input.match(/\bdue\s+(?:on\s+)?(\d{4}-\d{2}-\d{2})/i)?.[1];
  const duration = input.match(/\b(?:duration|for)\s+(\d+)\s*(minutes?|mins?|hours?|hrs?)\b/i);
  const assignedTo = input.match(/\bassign(?:ed)?\s+to\s+([\w.+-]+@[\w.-]+\.[a-z]{2,}|\S+)/i)?.[1];

  if (startDate) project.startDate = startDate;
  if (endDate) project.endDate = endDate;
  if (duration) {
    const amount = Number(duration[1]);
    project.durationMinutes = /hours?|hrs?/i.test(duration[2]) ? amount * 60 : amount;
  }
  if (assignedTo) project.assignedTo = assignedTo;

  return Object.keys(project).length ? project : undefined;
}

function parseApiEnvironmentIntent(input: string, lower: string): { apiEnvironment?: ApiEnvironment; apiBaseUrl?: string } | undefined {
  const explicitUrlMatch = input.trim().match(/^(?:use|switch|set|change)\s+(?:(?:the\s+)?api\s+)?(?:base\s*url|endpoint|environment|env)\s+(?:(?:to|at|is|=)\s+)?(https?:\/\/[^\s"'`]+)\s*$/i);
  if (explicitUrlMatch?.[1]) {
    return { apiBaseUrl: explicitUrlMatch[1] };
  }

  const explicitEnvironmentMatch = input.trim().match(/^(?:use|switch|set|change)\s+(?:(?:the\s+)?(?:api\s+)?(?:environment|env|endpoint)\s+)?(?:(?:to|for)\s+)?(production|staging|prod|stage|stg)\s*[.!]?$/i);
  if (explicitEnvironmentMatch?.[1]) {
    const parsedEnv = parseApiEnvironmentValue(explicitEnvironmentMatch[1]);
    if (parsedEnv) return { apiEnvironment: parsedEnv };
  }

  return undefined;
}

function parseApiKeyIntent(input: string, lower: string): { apiEnvironment?: ApiEnvironment; apiKey?: string } | undefined {
  const apiKeyMatch = input.trim().match(/^(?:set|use|change|update|store)\s+(?:(?:staging|production|prod|stage|stg)\s+)?(?:api\s+)?key\s+(?:to|is|:|=)\s+(?:"([^"]+)"|'([^']+)'|([^\s"'`]+))\s*$/i);
  if (!apiKeyMatch) return undefined;

  const rawApiKey = apiKeyMatch[1] ?? apiKeyMatch[2] ?? apiKeyMatch[3];
  if (!rawApiKey) return undefined;

  const envMatch = lower.match(/\b(staging|production|prod|stage|stg)\b/i);
  const apiEnvironment = parseApiEnvironmentValue(envMatch?.[1] ?? '');
  return { apiEnvironment, apiKey: rawApiKey };
}

// ─── Intent Parser ───────────────────────────────────────────────────────────
export function parseIntent(input: string): ParsedIntent {
  const lower = input.toLowerCase();
  if (/^(?:setup|set up)(?:\s+(?:skill|encryption|encrypted access))?\s*$/i.test(input.trim())) {
    return { intent: 'setup_encryption', entities: {} };
  }
  if (/^(?:(?:show|check|get)\s+)?(?:connection|skill|api)\s+status\s*$/i.test(input.trim()) ||
      /^(?:am i connected|is (?:the )?(?:skill|mylister) connected|check (?:my )?connection)\??$/i.test(input.trim())) {
    return { intent: 'connection_status', entities: {} };
  }

  // Extract quoted text
  const itemText = extractQuotedText(input);

  // Extract list name: "to my X list", "in my X list", "get my X list", "show X list"
  const listName =
    normalizeListName(input.match(/\b(?:to|in|on)\s+(?:my\s+)?(.+?)\s+list\b/i)?.[1]) ??
    normalizeListName(input.match(/\badd\s+to\s+(?:my\s+)?(.+?)(?::|$)/i)?.[1]) ??
    extractListName(input, ['add', 'create', 'put', 'get', 'show', 'view', 'list', 'find', 'search', 'export', 'email', 'send', 'archive', 'unarchive', 'update', 'edit', 'rename', 'change']);

  // Extract new list name for "create a new list called X" / "create list X"
  const createTypedListMatch = input.match(/(?:create|make|add)\s*(?:a\s+new\s+)?(standard|notebook|journal|project)\s+list\s*(?:called|named|\s)([^\n,]+)/i);
  const createListMatch = input.match(/(?:create|make|add)\s*(?:a\s+new\s+)?list\s*(?:called|named|\s)([^\n,]+)/i);
  const newListName = createTypedListMatch ? createTypedListMatch[2].trim() : (createListMatch ? createListMatch[1].trim() : undefined);
  const explicitCreateListType = createTypedListMatch?.[1]?.toLowerCase() === 'journal' ? 'notebook' : createTypedListMatch?.[1]?.toLowerCase();

  // Extract list name for delete: "delete my X list" or "delete list X"
  // Handles: "delete my work list" → work
  const deleteListMatch = input.match(/^delete\s+(?:my\s+)?(.+?)\s+list(?:\s+(?:force|permanently))?$/i);
  const deleteListName = deleteListMatch ? deleteListMatch[1].trim() : undefined;
  // Also handle "delete list X": extract X after "delete list "
  const deleteListAltMatch = input.match(/^delete\s+list\s+(.+?)(?:\s+(?:force|permanently))?$/i);
  const deleteListAltName = deleteListAltMatch ? deleteListAltMatch[1].trim() : undefined;
  const finalDeleteListName = deleteListName || deleteListAltName;

  // Extract item ID: "item 123" or "id 123" or "#123" or MongoDB ObjectId (24 hex chars)
  const idMatch = lower.match(/(?:item\s*|id\s*|#)([a-f0-9]{24}|\d+)/i);
  const itemId = idMatch ? idMatch[1] : undefined;

  // Extract note ID: "note 123" or "note_id 123" or similar (MongoDB ObjectId or numeric)
  const noteIdMatch = lower.match(/note\s*(?:id\s*)?([a-f0-9]{24}|\d+)/i);
  // Only extract noteId if it's explicitly requested (not just an item ID)
  const noteId = /(?:update|edit|change|delete|remove)\s+note/i.test(lower) || /note\s+(?:id\s*)?[a-f0-9]{24}/i.test(lower) ? (noteIdMatch ? noteIdMatch[1] : undefined) : undefined;

  // Extract recipient for email-like commands (email address, alias, or contact name)
  const emailMatch = extractRecipientInput(input);
  const email = emailMatch;

  // Extract format: "as json", "as html"
  const formatMatch = lower.match(/as\s+(json|html)/i);
  const format = formatMatch ? formatMatch[1] as 'json' | 'html' : undefined;

  // Extract theme: "theme light", "theme dark"
  const themeMatch = lower.match(/theme\s+(light|dark)/i);
  const theme = themeMatch ? themeMatch[1] as 'light' | 'dark' : undefined;

  // Include archived flag
  const includeArchived = /include\s+archived|with\s+archived/i.test(lower);
  // Priority flag
  const priority = /priority|urgent|important/i.test(lower);
  const reminder = parseSimpleReminder(input);
  const listType = (explicitCreateListType as 'standard' | 'notebook' | 'project' | undefined) ??
    (/\bproject\b/i.test(lower) ? 'project' : (/\bnotebook|journal\b/i.test(lower) ? 'notebook' : undefined));
  const notes = extractTrailingQuotedValues(input, ['note', 'notes']);
  const comments = extractTrailingQuotedValues(input, ['comment', 'comments']);
  const project = parseProjectData(input);
  const forceDelete = /\b(?:force|permanently)\b/i.test(input);

  const uploadImageMatch = input.match(/^(?:upload|add)\s+image\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+(?:to|for)\s+(?:item\s+)?([a-f0-9]{24}|\d+))?/i);
  if (uploadImageMatch) {
    return {
      intent: 'upload_image',
      entities: {
        filePath: uploadImageMatch[1] ?? uploadImageMatch[2] ?? uploadImageMatch[3],
        itemId: uploadImageMatch[4],
        listName,
      },
    };
  }

  const uploadVoiceMatch = input.match(/^(?:upload|add)\s+voice\s+(?:"([^"]+)"|'([^']+)'|(\S+))(?:\s+(?:to|for)\s+(?:item\s+)?([a-f0-9]{24}|\d+))?/i);
  if (uploadVoiceMatch) {
    const durationMatch = input.match(/\b(?:duration|for)\s+(\d+(?:\.\d+)?)\s*(?:seconds?|secs?)\b/i);
    return {
      intent: 'upload_voice',
      entities: {
        filePath: uploadVoiceMatch[1] ?? uploadVoiceMatch[2] ?? uploadVoiceMatch[3],
        itemId: uploadVoiceMatch[4],
        listName,
        duration: durationMatch ? Number(durationMatch[1]) : undefined,
        transcribe: /\btranscrib(?:e|ed|ing)\b/i.test(input),
      },
    };
  }

  const uploadAttachmentMatch = input.match(/^(?:attach|upload)\s+(?:file|attachment)\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+to\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (uploadAttachmentMatch) {
    return {
      intent: 'upload_attachment',
      entities: {
        filePath: uploadAttachmentMatch[1] ?? uploadAttachmentMatch[2] ?? uploadAttachmentMatch[3],
        itemId: uploadAttachmentMatch[4],
      },
    };
  }

  const deleteAttachmentMatch = input.match(/^(?:delete|remove)\s+attachment\s+([a-f0-9]{24}|\d+)\s+from\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (deleteAttachmentMatch) {
    return { intent: 'delete_attachment', entities: { attachmentId: deleteAttachmentMatch[1], itemId: deleteAttachmentMatch[2] } };
  }

  const deleteItemImageMatch = input.match(/^(?:delete|remove)\s+(?:the\s+)?image\s+(?:from|on)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (deleteItemImageMatch) {
    return { intent: 'delete_item_image', entities: { itemId: deleteItemImageMatch[1] } };
  }

  const fileUrlMatch = input.match(/^(?:get|show|generate)\s+(?:a\s+)?file\s+url\s+for\s+["']?(.+?)["']?(?:\s+expires\s+(\d+))?$/i);
  if (fileUrlMatch) {
    return { intent: 'file_url', entities: { fileKey: fileUrlMatch[1].trim(), expiresIn: fileUrlMatch[2] ? Number(fileUrlMatch[2]) : undefined } };
  }

  const apiKeyIntent = parseApiKeyIntent(input, lower);
  if (apiKeyIntent) {
    return { intent: 'set_api_key', entities: apiKeyIntent };
  }

  const apiEnvIntent = parseApiEnvironmentIntent(input, lower);
  if (apiEnvIntent) {
    return { intent: 'set_api_environment', entities: apiEnvIntent };
  }

  if (/^(?:check|show|get)\s+(?:the\s+)?(?:api\s+)?health\b/i.test(lower)) {
    return { intent: 'api_health', entities: {} };
  }
  if (/^(?:show|get|check)\s+(?:the\s+)?(?:api\s+)?version\b/i.test(lower)) {
    return { intent: 'api_version', entities: {} };
  }

  const updateItemCommentMatch = input.match(/^(?:update|edit|change)\s+comment\s+([a-f0-9]{24}|\d+)\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (updateItemCommentMatch) {
    return { intent: 'update_item_comment', entities: { commentId: updateItemCommentMatch[1], itemId: updateItemCommentMatch[2], note: itemText } };
  }
  const deleteItemCommentMatch = input.match(/^(?:delete|remove)\s+comment\s+([a-f0-9]{24}|\d+)\s+(?:on|from|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (deleteItemCommentMatch) {
    return { intent: 'delete_item_comment', entities: { commentId: deleteItemCommentMatch[1], itemId: deleteItemCommentMatch[2] } };
  }
  const getItemCommentsMatch = input.match(/^(?:show|get|list|view)\s+comments\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (getItemCommentsMatch) {
    return { intent: 'get_item_comments', entities: { itemId: getItemCommentsMatch[1] } };
  }
  const addItemCommentMatch = input.match(/^comment\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (addItemCommentMatch) {
    return { intent: 'add_item_comment', entities: { itemId: addItemCommentMatch[1], note: itemText } };
  }

  const updateNoteCommentMatch = input.match(/^(?:update|edit|change)\s+comment\s+([a-f0-9]{24}|\d+)\s+(?:on|for)\s+note\s+([a-f0-9]{24}|\d+)\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (updateNoteCommentMatch) {
    return { intent: 'update_note_comment', entities: { commentId: updateNoteCommentMatch[1], noteId: updateNoteCommentMatch[2], itemId: updateNoteCommentMatch[3], note: itemText } };
  }
  const deleteNoteCommentMatch = input.match(/^(?:delete|remove)\s+comment\s+([a-f0-9]{24}|\d+)\s+(?:on|from|for)\s+note\s+([a-f0-9]{24}|\d+)\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (deleteNoteCommentMatch) {
    return { intent: 'delete_note_comment', entities: { commentId: deleteNoteCommentMatch[1], noteId: deleteNoteCommentMatch[2], itemId: deleteNoteCommentMatch[3] } };
  }
  const getNoteCommentsMatch = input.match(/^(?:show|get|list|view)\s+comments\s+(?:on|for)\s+note\s+([a-f0-9]{24}|\d+)\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (getNoteCommentsMatch) {
    return { intent: 'get_note_comments', entities: { noteId: getNoteCommentsMatch[1], itemId: getNoteCommentsMatch[2] } };
  }
  const addNoteCommentMatch = input.match(/^comment\s+(?:on|for)\s+note\s+([a-f0-9]{24}|\d+)\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (addNoteCommentMatch) {
    return { intent: 'add_note_comment', entities: { noteId: addNoteCommentMatch[1], itemId: addNoteCommentMatch[2], note: itemText } };
  }

  const reorderNotesMatch = input.match(/^reorder\s+notes?\s+(?:on|for)\s+item\s+([a-f0-9]{24}|\d+)(?:\s*(?:in\s+(?:the\s+)?order|as|to)\s*:?\s*(.+))?$/i);
  if (reorderNotesMatch) {
    const noteIds = (reorderNotesMatch[2] ?? '').match(/[a-f0-9]{24}|\d+/gi) ?? [];
    return { intent: 'reorder_notes', entities: { itemId: reorderNotesMatch[1], noteIds } };
  }

  if (/^(?:show|get|view)\s+item\s+([a-f0-9]{24}|\d+)(?:\s+(?:details|info))?$/i.test(lower)) {
    return { intent: 'get_item', entities: { itemId } };
  }

  // ── Intent Classification ──

  // Export priority items (check before generic export)
  if (/^(what|which|show|list|get)\b.*\b(priority|urgent|important)\b.*\b(items?|tasks?)\b/i.test(lower)) {
    return { intent: 'get_priority', entities: { listName } };
  }

  if (/^export\b/.test(lower) && priority) {
    return { intent: 'export_priority', entities: { format, theme, includeArchived } };
  }

  // Email priority items (check before generic email list)
  if (/^(?:email|send)\b/.test(lower) && priority) {
    return { intent: 'email_priority', entities: { email, theme, includeArchived } };
  }

  // Export a single item before generic export-list handling.
  const exportItemMatch = input.match(/^export\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (exportItemMatch) {
    return { intent: 'export_item', entities: { itemId: exportItemMatch[1], format, theme } };
  }

  // Export list
  if (/^export\b/.test(lower)) {
    return { intent: 'export_list', entities: { listName, format, theme, includeArchived } };
  }

  // Email a single item before generic email-list handling.
  const emailItemMatch = input.match(/^(?:email|send)\s+item\s+([a-f0-9]{24}|\d+)/i);
  if (emailItemMatch) {
    return { intent: 'email_item', entities: { itemId: emailItemMatch[1], email, theme } };
  }

  // Email list
  if (/^(?:email|send)\b/.test(lower) && /list/.test(lower)) {
    return { intent: 'email_list', entities: { listName, email, theme, includeArchived } };
  }

  // Create list (before add_item - "create a new list called X")
  if (/^create\s*(a\s+new)?\s*(?:standard|notebook|journal|project)?\s*list/i.test(lower)) {
    const listNameWithoutType = createTypedListMatch ? newListName : newListName?.replace(/\s+(?:standard|notebook|journal|project)\s*$/i, '').trim();
    return { intent: 'create_list', entities: { listName: listNameWithoutType, listType } };
  }

  // Delete list: "delete my X list" (captures X) or "delete list X" (captures X)
  // For "delete list X": don't use deleteListMatch (it expects 'list' at end)
  const isDeleteListPattern = /^delete\s+(?:my\s+)?.*\s+list(?:\s+(?:force|permanently))?$/i.test(lower) || /^delete\s+list\s+/i.test(lower);
  if (isDeleteListPattern && finalDeleteListName) {
    return { intent: 'delete_list', entities: { listName: finalDeleteListName, forceDelete } };
  }

  // Search (check before get_items - "search for X" vs "search my X list")
  if (/^(search|find)\b/.test(lower) && !/\blist\b/.test(lower)) {
    const searchQuery = itemText ?? input.replace(/^\s*(?:search|find)\s+(?:for\s+)?/i, '').trim();
    return { intent: 'search', entities: { searchQuery, includeNotes: /with\s+notes/i.test(lower), includeArchived: /include\s+archived|with\s+archived/i.test(lower) } };
  }

  // List summary (must come before get_items)
  if (/^(lists?\s+)?summary/i.test(lower) || /get\s+lists?\s+summary/i.test(lower)) {
    return { intent: 'list_summary', entities: { includeArchived: /include\s+archived|with\s+archived/i.test(lower) } };
  }

  // "get my lists" / "show lists" should list all lists, not look for a list named "my".
  if (/^(get|show|list|view)\s+(?:my\s+)?lists\b/i.test(lower)) {
    return { intent: 'get_items', entities: {} };
  }

  // Archive list (must come before get_items/delete_item)
  if (/^archive\b/.test(lower) && /\blist\b/.test(lower)) {
    return { intent: 'archive_list', entities: { listName } };
  }

  // Unarchive list
  if (/^unarchive\b/.test(lower) && /\blist\b/.test(lower)) {
    return { intent: 'unarchive_list', entities: { listName } };
  }

  // Share list with user
  const shareMatch = input.match(/share\s+(?:my\s+)?(.+?)\s+list\s+with\s+(\S+)/i);
  if (shareMatch) {
    return { intent: 'share_list', entities: { listName: normalizeListName(shareMatch[1]), userId: shareMatch[2], permission: /as\s+(read|edit|admin)/i.test(lower) ? lower.match(/as\s+(read|edit|admin)/i)![1] as any : 'edit' } };
  }
  // "list users of my X list" / "show users for my X list"
  const listUsersMatch = input.match(/(?:list|show|get)\s+users\s+(?:for|of)\s+(?:my\s+)?(.+?)\s+list/i);
  if (listUsersMatch) {
    return { intent: 'list_users', entities: { listName: normalizeListName(listUsersMatch[1]) } };
  }
  // "remove user X from my Y list"
  const removeUserMatch = input.match(/remove\s+user\s+(\S+)\s+from\s+(?:my\s+)?(.+?)\s+list/i);
  if (removeUserMatch) {
    return { intent: 'remove_list_user', entities: { userId: removeUserMatch[1], listName: normalizeListName(removeUserMatch[2]) } };
  }

  // Update note
  if (/^(update|edit|change|modify)\s+note/i.test(lower)) {
    return { intent: 'update_note', entities: { itemId, noteId, note: itemText } };
  }

  // Delete note
  if (/^(delete|remove)\s+note/i.test(lower)) {
    return { intent: 'delete_note', entities: { itemId, noteId } };
  }

  // Reorder lists (must come before add_item)
  if (/^reorder\s+lists?/i.test(lower)) {
    // Parse comma-separated list IDs
    const idMatches = lower.match(/([a-f0-9]{24})/g);
    return { intent: 'reorder_lists', entities: { listIds: idMatches || undefined } as any };
  }

  // Reorder items in a list
  if (/^reorder\s+(?:items\s+)?(?:in\s+)?(?:my\s+)?.+?\s+list/i.test(lower)) {
    const reorderMatch = input.match(/^reorder\s+(?:items\s+)?(?:in\s+)?(?:my\s+)?(.+?)\s+list/i);
    const idMatches = lower.match(/([a-f0-9]{24})/g);
    return { intent: 'reorder_items', entities: { listName: normalizeListName(reorderMatch?.[1]), itemIds: idMatches || undefined } as any };
  }

  // Move completed items
  if (/^move\s+completed\s+(?:from\s+)?(?:my\s+)?.+?\s+list\s+to\s+(?:my\s+)?.+?\s+list/i.test(lower)) {
    const mcMatch = input.match(/^move\s+completed\s+(?:from\s+)?(?:my\s+)?(.+?)\s+list\s+to\s+(?:my\s+)?(.+?)\s+list/i);
    return { intent: 'move_completed', entities: { listName: normalizeListName(mcMatch?.[1]) } };
  }
  if (/^move\s+completed\s+(?:items\s+)?(?:to\s+(?:the\s+)?)?bottom\s+(?:of|in)\s+(?:my\s+)?.+?\s+list/i.test(lower)) {
    const mcMatch = input.match(/^move\s+completed\s+(?:items\s+)?(?:to\s+(?:the\s+)?)?bottom\s+(?:of|in)\s+(?:my\s+)?(.+?)\s+list/i);
    return { intent: 'move_completed', entities: { listName: normalizeListName(mcMatch?.[1]) } };
  }

  // Update list (rename, change description, etc.)
  if (/^(update|edit|rename|change)\s+(?:my\s+)?.+?\s+list/i.test(lower)) {
    const ulMatch = input.match(/^(update|edit|rename|change)\s+(?:my\s+)?(.+?)\s+list/i);
    return { intent: 'update_list', entities: { listName: normalizeListName(ulMatch?.[2]), itemText, listType } };
  }

  // Update list user permission
  const updateUserPermMatch = input.match(/(?:update|change|set)\s+(?:user\s+)?(\S+)\s+(?:permission|access)\s+(?:on|for)\s+(?:my\s+)?(.+?)\s+list\s+to\s+(read|edit|admin)/i);
  if (updateUserPermMatch) {
    return { intent: 'update_list_user', entities: { userId: updateUserPermMatch[1], listName: normalizeListName(updateUserPermMatch[2]), permission: updateUserPermMatch[3] as any } };
  }

  if (/^(make|set)\b/i.test(lower) && itemText && listName && priority) {
    return { intent: 'update_item', entities: { itemText, listName, priority: true } };
  }

  // Get list details only when explicitly requested. Plain "show X list" lists items.
  if (/^(get|show|view)\s+(?:my\s+)?.+?\s+list\s+(?:details|info)$/i.test(lower)) {
    return { intent: 'get_list', entities: { listName } };
  }

  // Add item
  if (/^(add|create|new|put)\b/.test(lower)) {
    return { intent: 'add_item', entities: { itemText, listName, priority, reminder, notes, comments, project } };
  }

  // Get items / list (generic fallback for show/view/find/list/get + list name)
  if (/^(get|show|list|view|find|search)\b/.test(lower)) {
    if (priority) {
      return { intent: 'get_priority', entities: { listName } };
    }
    return { intent: 'get_items', entities: { listName, includeArchived } };
  }

  // Mark done
  if (/^(mark|complete|done|finish)\b/.test(lower)) {
    return { intent: 'mark_done', entities: { itemId } };
  }

  // Remove item
  if (/^(remove|delete|drop|clear)\b/.test(lower)) {
    return { intent: 'remove_item', entities: { itemId } };
  }

  // Update item
  if (/^(update|edit|change|modify|rename)\b/.test(lower)) {
    return { intent: 'update_item', entities: { itemId, itemText, reminder } };
  }

  // Move item
  if (/^(move|transfer)\b/.test(lower)) {
    return { intent: 'move_item', entities: { itemId, listName } };
  }

  // Add note
  if (/^(note|memo)\b/.test(lower)) {
    return { intent: 'add_note', entities: { itemId, note: itemText } };
  }

  return { intent: 'unknown', entities: {} };
}

// ─── API Client ──────────────────────────────────────────────────────────────
class ListerClient {
  private baseUrl: string;
  private apiKey: string;
  private expectedHost: string;

  constructor(baseUrl = CONFIG.baseUrl, apiKey = CONFIG.apiKey) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.apiKey = apiKey;
    this.expectedHost = new URL(this.baseUrl).host;
  }

  private getAuthHeader(): Record<string, string> {
    return {
      'X-API-Key': this.apiKey,
      'Accept': 'application/json',
      'Content-Type': 'application/json',
    };
  }

  private getMultipartHeader(): Record<string, string> {
    // Let fetch add the multipart boundary; setting Content-Type manually breaks uploads.
    return {
      'X-API-Key': this.apiKey,
      'Accept': 'application/json',
    };
  }

  private fileUrl(fileKey: string, suffix = ''): string {
    const encodedKey = fileKey.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    return `${this.baseUrl}/v1/files/${encodedKey}${suffix}`;
  }

  private async parseResponse(res: any): Promise<ParsedApiResponse> {
    const finalHost = res.url ? new URL(res.url).host : this.expectedHost;
    const contentType = res.headers?.get?.('content-type') ?? '';
    if (finalHost !== this.expectedHost) {
      return {
        ok: false,
        status: res.status,
        data: null,
        error: `API request was redirected from ${this.expectedHost} to ${finalHost}. Check your active API base URL and API DNS routing.`,
      };
    }
    if (contentType && !contentType.includes('application/json')) {
      const text = await res.text().catch(() => '');
      return {
        ok: false,
        status: res.status,
        data: null,
        error: `Expected JSON from API but received ${contentType || 'non-JSON'} (${res.status}). ${text.slice(0, 160).trim()}`,
      };
    }
    const raw = await res.json().catch(() => null) as any;
    // API wraps data in { success, data } or returns array
    const data = Array.isArray(raw) ? raw : (raw?.data ?? raw);
    const detail = raw?.detail ?? raw?.message ?? raw?.error ?? res.statusText;
    const error = typeof detail === 'string' ? detail : JSON.stringify(detail);
    return { ok: res.ok && raw !== null && raw?.success !== false, status: res.status, data, error,
      nextCursor: typeof raw?.nextCursor === 'string' ? raw.nextCursor : null };
  }

  async getLists(options?: { includeArchived?: boolean }): Promise<ListerResponse> {
    try {
      const params = new URLSearchParams();
      if (options?.includeArchived) params.set('includeArchived', 'true');
      const url = `${this.baseUrl}/v1/lists${params.toString() ? '?' + params : ''}`;
      const res = await fetch(url, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      const lists = Array.isArray(data) ? data : [];
      return { success: ok, message: ok ? `Found ${lists.length} lists` : `Failed: ${error}`, data: lists };
    } catch (err) {
      return { success: false, message: `Error fetching lists: ${err}` };
    }
  }

  async deleteList(listId: string, force = false): Promise<ListerResponse> {
    try {
      const url = `${this.baseUrl}/v1/lists/${listId}${force ? '?force=true' : ''}`;
      const res = await fetch(url, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'List deleted' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error deleting list: ${err}` };
    }
  }

  async createList(name: string, type?: 'standard' | 'notebook' | 'project'): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ name, ...(type ? { type } : {}) }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `List '${name}' created` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error creating list: ${err}` };
    }
  }

  async getItems(listId: string, options?: { includeArchived?: boolean }): Promise<ListerResponse> {
    try {
      const suffix = options?.includeArchived ? '?includeArchived=true' : '';
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/items${suffix}`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      const items = Array.isArray(data) ? data : [];
      return { success: ok, message: ok ? `Found ${items.length} items` : `Failed: ${error}`, data: items };
    } catch (err) {
      return { success: false, message: `Error fetching items: ${err}` };
    }
  }

  async addItem(
    listId: string,
    content: string,
    isPriority: boolean,
    options?: {
      reminder?: any;
      notes?: string[];
      comments?: string[];
      project?: ParsedIntent['entities']['project'];
    },
  ): Promise<ListerResponse> {
    try {
      const body = {
        content,
        type: 'text',
        status: 'new',
        isPriority,
        ...(options?.reminder ? { reminder: options.reminder } : {}),
        ...(options?.notes?.length ? { notes: options.notes.map(note => ({ content: note })) } : {}),
        ...(options?.comments?.length ? { comments: options.comments.map(comment => ({ content: comment })) } : {}),
        ...(options?.project ? { project: options.project } : {}),
      };
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/items`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify(body),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `'${content}' added to list` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error adding item: ${err}` };
    }
  }

  async updateItem(itemId: string, updates: Record<string, any>): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}`, {
        method: 'PATCH',
        headers: this.getAuthHeader(),
        body: JSON.stringify(updates),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Item updated' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error updating item: ${err}` };
    }
  }

  async getItem(itemId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Item details' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error fetching item: ${err}` };
    }
  }

  async deleteItem(itemId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      const { ok, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Item deleted' : `Failed: ${error}` };
    } catch (err) {
      return { success: false, message: `Error deleting item: ${err}` };
    }
  }

  async moveItem(itemId: string, targetListId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/move`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ targetListId }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Item moved' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error moving item: ${err}` };
    }
  }

  async addNote(itemId: string, content: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ content }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Note added' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error adding note: ${err}` };
    }
  }

  async reorderNotes(itemId: string, noteIds: string[]): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/reorder`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ order: noteIds }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Notes reordered' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error reordering notes: ${err}` };
    }
  }

  async exportItem(itemId: string, options: { format?: 'json' | 'html'; theme?: 'light' | 'dark'; filename?: string }): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/export`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ format: options.format || 'json', theme: options.theme, filename: options.filename }),
      });
      if (res.ok) {
        const contentType = res.headers.get('content-type') ?? '';
        if (contentType.includes('text/html')) {
          const html = await res.text();
          return { success: true, message: `Item exported as HTML (${Buffer.byteLength(html)} bytes)`, data: { format: 'html', size: Buffer.byteLength(html), html } };
        }
        const { ok, data, error } = await this.parseResponse(res);
        return { success: ok, message: ok ? 'Item exported as JSON' : `Failed: ${error}`, data };
      }
      const { data, error } = await this.parseResponse(res);
      return { success: false, message: `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error exporting item: ${err}` };
    }
  }

  async emailItem(itemId: string, options: { toEmail?: string; theme?: 'light' | 'dark' }): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/export/email`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ toEmail: options.toEmail, theme: options.theme }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Item email request accepted' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error emailing item: ${err}` };
    }
  }

  async addItemComment(itemId: string, content: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/comments`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ content }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Comment added' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error adding item comment: ${err}` };
    }
  }

  async getItemComments(itemId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/comments`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      const comments = Array.isArray(data) ? data : [];
      return { success: ok, message: ok ? `Found ${comments.length} comments` : `Failed: ${error}`, data: comments };
    } catch (err) {
      return { success: false, message: `Error fetching item comments: ${err}` };
    }
  }

  async updateItemComment(itemId: string, commentId: string, content: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/comments/${commentId}`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ content }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Comment updated' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error updating item comment: ${err}` };
    }
  }

  async deleteItemComment(itemId: string, commentId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/comments/${commentId}`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      return { success: res.ok, message: res.ok ? 'Comment deleted' : 'Failed to delete comment' };
    } catch (err) {
      return { success: false, message: `Error deleting item comment: ${err}` };
    }
  }

  async addNoteComment(itemId: string, noteId: string, content: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}/comments`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ content }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Note comment added' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error adding note comment: ${err}` };
    }
  }

  async getNoteComments(itemId: string, noteId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}/comments`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      const comments = Array.isArray(data) ? data : [];
      return { success: ok, message: ok ? `Found ${comments.length} note comments` : `Failed: ${error}`, data: comments };
    } catch (err) {
      return { success: false, message: `Error fetching note comments: ${err}` };
    }
  }

  async updateNoteComment(itemId: string, noteId: string, commentId: string, content: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}/comments/${commentId}`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ content }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Note comment updated' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error updating note comment: ${err}` };
    }
  }

  async deleteNoteComment(itemId: string, noteId: string, commentId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}/comments/${commentId}`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      return { success: res.ok, message: res.ok ? 'Note comment deleted' : 'Failed to delete note comment' };
    } catch (err) {
      return { success: false, message: `Error deleting note comment: ${err}` };
    }
  }

  async getPriorityItems(): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/priority`, {
        headers: this.getAuthHeader(),
      });
      const { ok, status, data, error } = await this.parseResponse(res);
      const items = Array.isArray(data) ? data : [];
      if (!ok && status === 404 && error === 'Item not found') {
        return this.getPriorityItemsFallback();
      }
      return { success: ok, message: ok ? `Found ${items.length} priority items` : `Failed: ${error}`, data: items };
    } catch (err) {
      return { success: false, message: `Error fetching priority items: ${err}` };
    }
  }

  private async getPriorityItemsFallback(): Promise<ListerResponse> {
    const listsResult = await this.getLists();
    if (!listsResult.success || !Array.isArray(listsResult.data)) {
      return { success: false, message: `Failed: ${listsResult.message}` };
    }

    const listResults = await Promise.all(listsResult.data.map(async (list: any) => {
      if (!list.id) return [];
      const itemsResult = await this.getItems(list.id);
      if (!itemsResult.success || !Array.isArray(itemsResult.data)) return [];
      return itemsResult.data
        .filter((item: any) => item.isPriority)
        .map((item: any) => ({ ...item, listName: list.name }));
    }));
    const priorityItems = listResults.flat();

    return {
      success: true,
      message: `Found ${priorityItems.length} priority items`,
      data: priorityItems,
    };
  }

  async exportList(listId: string, options: { format?: 'json' | 'html'; theme?: 'light' | 'dark'; includeArchived?: boolean; filename?: string }): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/export`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({
          format: options.format || 'json',
          theme: options.theme,
          includeArchived: options.includeArchived,
          filename: options.filename,
        }),
      });
      if (res.ok) {
        const contentType = res.headers.get('content-type');
        if (contentType?.includes('text/html')) {
          const html = await res.text();
          return { success: true, message: `List exported as HTML (${Buffer.byteLength(html)} bytes)`, data: { format: 'html', size: Buffer.byteLength(html), html } };
        }
        const { ok, data, error } = await this.parseResponse(res);
        return { success: ok, message: ok ? 'List exported as JSON' : `Failed: ${error}`, data };
      }
      const { data, error } = await this.parseResponse(res);
      return { success: false, message: `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error exporting list: ${err}` };
    }
  }

  async exportPriorityItems(options: { format?: 'json' | 'html'; theme?: 'light' | 'dark'; includeArchived?: boolean; filename?: string }): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/priority/export`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({
          format: options.format || 'json',
          theme: options.theme,
          includeArchived: options.includeArchived,
          filename: options.filename,
        }),
      });
      if (res.ok) {
        const contentType = res.headers.get('content-type');
        if (contentType?.includes('text/html')) {
          const html = await res.text();
          return { success: true, message: `Priority items exported as HTML (${Buffer.byteLength(html)} bytes)`, data: { format: 'html', size: Buffer.byteLength(html), html } };
        }
        const { ok, data, error } = await this.parseResponse(res);
        return { success: ok, message: ok ? 'Priority items exported as JSON' : `Failed: ${error}`, data };
      }
      const { data, error } = await this.parseResponse(res);
      return { success: false, message: `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error exporting priority items: ${err}` };
    }
  }

  async emailList(listId: string, options: { toEmail?: string; theme?: 'light' | 'dark'; includeArchived?: boolean }): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/export/email`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({
          toEmail: options.toEmail,
          theme: options.theme,
          includeArchived: options.includeArchived,
        }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'List email accepted for delivery' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error emailing list: ${err}` };
    }
  }

  async emailPriorityItems(options: { toEmail?: string; theme?: 'light' | 'dark'; includeArchived?: boolean }): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/priority/export/email`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({
          toEmail: options.toEmail,
          theme: options.theme,
          includeArchived: options.includeArchived,
        }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Priority items email accepted for delivery' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error emailing priority items: ${err}` };
    }
  }

  async search(query: string, options: { limit?: number; includeArchived?: boolean; includeNotes?: boolean }): Promise<ListerResponse> {
    try {
      const params = new URLSearchParams({ q: query });
      if (options.limit) params.set('limit', String(options.limit));
      if (options.includeArchived) params.set('include_archived', 'true');
      if (options.includeNotes) params.set('include_notes', 'true');
      const res = await fetch(`${this.baseUrl}/v1/search?${params}`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data: json, error } = await this.parseResponse(res);
      const data = json?.data ?? json?.results ?? json;
      const items = Array.isArray(data) ? data : (data?.items ?? []);
      const totalResults = json?.totalResults ?? items.length;
      return { success: ok, message: ok ? `Found ${totalResults} results` : `Failed: ${error}`, data: items };
    } catch (err) {
      return { success: false, message: `Error searching: ${err}` };
    }
  }

  async getListsSummary(options: { includeArchived?: boolean }): Promise<ListerResponse> {
    try {
      const params = new URLSearchParams();
      if (options.includeArchived) params.set('includeArchived', 'true');
      const url = `${this.baseUrl}/v1/lists/summary${params.toString() ? '?' + params : ''}`;
      const res = await fetch(url, { headers: this.getAuthHeader() });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Lists summary' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error fetching lists summary: ${err}` };
    }
  }

  async archiveList(listId: string, archived: boolean): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/archive`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ archived }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? (archived ? 'List archived' : 'List unarchived') : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error archiving list: ${err}` };
    }
  }

  async shareList(listId: string, userId: string, permission: 'read' | 'edit' | 'admin'): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/share`, {
        method: 'POST',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ userId, permission }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `List shared with ${userId} (${permission})` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error sharing list: ${err}` };
    }
  }

  async getListUsers(listId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/users`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      const users = Array.isArray(data) ? data : [];
      return { success: ok, message: ok ? `Found ${users.length} users` : `Failed: ${error}`, data: users };
    } catch (err) {
      return { success: false, message: `Error fetching list users: ${err}` };
    }
  }

  async findContacts(query: string): Promise<ListerResponse> {
    const contacts: any[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    try {
      for (let page = 0; page < 100; page++) {
        const params = new URLSearchParams({ q: query, limit: '100' });
        if (cursor) params.set('cursor', cursor);
        const response = await fetch(`${this.baseUrl}/v1/contacts?${params}`, { headers: this.getAuthHeader() });
        if (response.status === 404 && page === 0) return { success: true, message: 'Contacts unavailable on this legacy API', data: null };
        const parsed = await this.parseResponse(response);
        if (!parsed.ok || !Array.isArray(parsed.data)) return { success: false, message: 'Contact lookup failed' };
        contacts.push(...parsed.data);
        const next = parsed.nextCursor;
        if (!next) return { success: true, message: 'Contacts resolved', data: contacts };
        if (typeof next !== 'string' || cursors.has(next)) return { success: false, message: 'Invalid contact pagination' };
        cursors.add(next);
        cursor = next;
      }
      return { success: false, message: 'Contact directory exceeds the lookup limit' };
    } catch {
      return { success: false, message: 'Contact lookup failed' };
    }
  }

  async removeListUser(listId: string, userId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/users/${userId}`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `User ${userId} removed from list` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error removing user from list: ${err}` };
    }
  }

  async updateListUser(listId: string, userId: string, permission: 'read' | 'edit' | 'admin'): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/users/${userId}`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ permission }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `User ${userId} permission updated to ${permission}` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error updating user permission: ${err}` };
    }
  }

  async reorderLists(listIds: string[]): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/reorder`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ order: listIds }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Lists reordered' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error reordering lists: ${err}` };
    }
  }

  async reorderItems(listId: string, itemIds: string[]): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/items/reorder`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ order: itemIds }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Items reordered' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error reordering items: ${err}` };
    }
  }

  async moveCompletedItems(listId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}/items/move-completed`, {
        method: 'POST',
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Completed items moved to bottom' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error moving completed items: ${err}` };
    }
  }

  async getListItem(listId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}`, {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'List details' : `Failed: ${error}`, data: data?.data ?? data };
    } catch (err) {
      return { success: false, message: `Error fetching list: ${err}` };
    }
  }

  async updateList(listId: string, updates: Record<string, any>): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/lists/${listId}`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify(updates),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'List updated' : `Failed: ${error}`, data: data?.data ?? data };
    } catch (err) {
      return { success: false, message: `Error updating list: ${err}` };
    }
  }

  async updateNote(itemId: string, noteId: string, content: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}`, {
        method: 'PUT',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ content }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Note updated' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error updating note: ${err}` };
    }
  }

  async deleteNote(itemId: string, noteId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      const { ok, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Note deleted' : `Failed: ${error}` };
    } catch (err) {
      return { success: false, message: `Error deleting note: ${err}` };
    }
  }

  async updateNoteStatus(itemId: string, noteId: string, status: 'new' | 'complete'): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/notes/${noteId}/status`, {
        method: 'PATCH',
        headers: this.getAuthHeader(),
        body: JSON.stringify({ status }),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `Note marked as ${status}` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error updating note status: ${err}` };
    }
  }

  private async uploadFile(url: string, filePath: string, fields: Record<string, string | number | boolean | undefined>): Promise<ListerResponse> {
    try {
      const form = new FormData();
      form.append('file', await fileFrom(filePath));
      for (const [name, value] of Object.entries(fields)) {
        if (value !== undefined) form.append(name, String(value));
      }
      const res = await fetch(url, {
        method: 'POST',
        headers: this.getMultipartHeader(),
        body: form,
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'File uploaded' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error uploading file: ${err}` };
    }
  }

  async uploadAttachment(itemId: string, filePath: string): Promise<ListerResponse> {
    return this.uploadFile(`${this.baseUrl}/v1/items/${itemId}/attachments`, filePath, {});
  }

  async deleteAttachment(itemId: string, attachmentId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/attachments/${attachmentId}`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Attachment deleted' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error deleting attachment: ${err}` };
    }
  }

  async deleteItemImage(itemId: string): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/items/${itemId}/image`, {
        method: 'DELETE',
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'Item image deleted' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error deleting item image: ${err}` };
    }
  }

  async uploadImage(filePath: string, options: { description?: string; listId?: string; itemId?: string }): Promise<ListerResponse> {
    return this.uploadFile(`${this.baseUrl}/v1/upload/image`, filePath, {
      description: options.description,
      list_id: options.listId,
      item_id: options.itemId,
    });
  }

  async uploadVoice(filePath: string, options: { duration?: number; transcribe?: boolean; listId?: string; itemId?: string }): Promise<ListerResponse> {
    return this.uploadFile(`${this.baseUrl}/v1/upload/voice`, filePath, {
      duration: options.duration,
      transcribe: options.transcribe,
      list_id: options.listId,
      item_id: options.itemId,
    });
  }

  async getFileUrl(fileKey: string, expiresIn = 3600): Promise<ListerResponse> {
    try {
      const res = await fetch(this.fileUrl(fileKey, `/url?expires_in=${expiresIn}`), {
        headers: this.getAuthHeader(),
      });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? 'File URL generated' : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error generating file URL: ${err}` };
    }
  }

  async getApiStatus(kind: 'health' | 'version'): Promise<ListerResponse> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/${kind}`, { headers: this.getAuthHeader() });
      const { ok, data, error } = await this.parseResponse(res);
      return { success: ok, message: ok ? `API ${kind}` : `Failed: ${error}`, data };
    } catch (err) {
      return { success: false, message: `Error checking API ${kind}: ${err}` };
    }
  }
}

// ─── List Name Matching ─────────────────────────────────────────────────────
function findListByName(lists: any[], searchName: string): any | undefined {
  const lower = searchName.toLowerCase().replace(/["']/g, '');
  // Exact match (case-insensitive)
  let match = lists.find(l => l.name?.toLowerCase() === lower);
  if (match) return match;
  // Starts-with match
  match = lists.find(l => l.name?.toLowerCase().startsWith(lower));
  if (match) return match;
  // Contains match
  match = lists.find(l => l.name?.toLowerCase().includes(lower));
  if (match) return match;
  // Remove possessive/punctuation and try again
  const clean = lower.replace(/['']s$/, '').replace(/[^a-z0-9]/g, '');
  match = lists.find(l => l.name?.toLowerCase().replace(/[^a-z0-9]/g, '').includes(clean));
  if (match) return match;
  return undefined;
}

// ─── Response Formatter ──────────────────────────────────────────────────────
function formatResponse(response: ListerResponse): string {
  if (!response.success) {
    return `❌ ${response.message}`;
  }

  let msg = `✅ ${response.message}\n`;

  if (response.data && Array.isArray(response.data)) {
    if (response.data.length === 0) {
      msg += '\n_(empty)_';
    } else {
      msg += response.data.map((item: any, i: number) => {
        const title = item.content || item.text || item.name || item.title || `Item ${i + 1}`;
        const priority = item.isPriority ? ' 🔥' : '';
        const done = item.status === 'complete' ? ' ✅' : '';
        return `${i + 1}. ${title}${priority}${done}`;
      }).join('\n');
    }
  } else if (response.data && typeof response.data === 'object') {
    msg += `\n\`\`\`json\n${JSON.stringify(response.data, null, 2)}\n\`\`\``;
  }

  return msg;
}

// ─── Helper: Resolve list with error ─────────────────────────────────────────
async function resolveList(listName: string, includeArchived: boolean = false): Promise<{ list: any } | { error: string }> {
  let lists = await client.getLists();
  if (!lists.success || !Array.isArray(lists.data)) {
    return { error: `❌ Could not fetch lists: ${lists.message}` };
  }
  let list = findListByName(lists.data, listName);
  // If not found and not already including archived, try again with archived
  if (!list && !includeArchived) {
    lists = await client.getLists({ includeArchived: true } as any);
    if (lists.success && Array.isArray(lists.data)) {
      list = findListByName(lists.data, listName);
    }
  }
  if (!list) {
    const names = (lists.data as any[]).map((l: any) => l.name).join(', ');
    return { error: `❌ List '${listName}' not found. Available: ${names}` };
  }
  return { list };
}

// ─── Main Handler ────────────────────────────────────────────────────────────
let runtimeBaseUrl = normalizeBaseUrl(CONFIG.baseUrl);
let runtimeApiEnvironment = resolveRuntimeApiEnvironment(runtimeBaseUrl);
let runtimeApiKey = configuredApiKey(runtimeBaseUrl);
let client = new ListerClient(runtimeBaseUrl, runtimeApiKey);

function getConfiguredApiBaseUrl(targetEnvironment: ApiEnvironment): string | undefined {
  return configuredBaseUrl(targetEnvironment);
}

function switchApiEnvironment(targetBaseUrl: string, note?: string): string {
  let normalizedBaseUrl: string;
  try {
    normalizedBaseUrl = trustedBaseUrl(targetBaseUrl);
    if (process.env.LISTER_ENVIRONMENT && environmentFor(normalizedBaseUrl) !== process.env.LISTER_ENVIRONMENT.toLowerCase()) {
      return '❌ LISTER_ENVIRONMENT pins this host to another environment. Change that host setting before switching.';
    }
    saveEnvironment(normalizedBaseUrl);
  } catch (error) {
    return `❌ Could not switch API environment: ${(error as Error).message}`;
  }

  runtimeBaseUrl = normalizedBaseUrl;
  runtimeApiEnvironment = resolveRuntimeApiEnvironment(runtimeBaseUrl);
  runtimeApiKey = configuredApiKey(runtimeBaseUrl);
  client = new ListerClient(runtimeBaseUrl, runtimeApiKey);
  const environment = runtimeApiEnvironment;
  const suffix = note ? ` ${note}` : '';
  if (!runtimeApiKey) {
    return `✅ API environment saved as ${environment} (${runtimeBaseUrl})${suffix}. Configure ${environment === 'staging' ? 'LISTER_STAGING_API_KEY' : environment === 'production' ? 'LISTER_PRODUCTION_API_KEY' : 'LISTER_API_KEY'} in the host environment before using it.`;
  }
  return `✅ API environment set to ${environment}${environment === 'custom' ? ` (${runtimeBaseUrl})` : ` (${normalizedBaseUrl})`}${suffix}.`;
}

function setRuntimeApiKey(targetApiKey: string, targetEnvironment?: ApiEnvironment): string {
  const effectiveEnvironment = targetEnvironment ?? runtimeApiEnvironment;
  const variable = effectiveEnvironment === 'staging' ? 'LISTER_STAGING_API_KEY' : effectiveEnvironment === 'production' ? 'LISTER_PRODUCTION_API_KEY' : 'LISTER_API_KEY';
  return `❌ Set ${variable} through the host's secret/environment settings. API keys are not accepted in conversation or command arguments. Then run "setup encryption".`;
}

async function skillMetadata(path: string, body?: unknown): Promise<any> {
  if (isIntegrationKey(runtimeApiKey)) throw new Error(INTEGRATION_LOCKED);
  if (!runtimeApiKey) throw new Error('Configure an API key in this host environment first.');
  trustedBaseUrl(runtimeBaseUrl);
  const response = await nodeFetch(`${runtimeBaseUrl}/v1/skill/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
    headers: { 'X-API-Key': runtimeApiKey, 'Accept': 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    size: 1024 * 1024,
  });
  if (response.status === 404) throw new Error('This API does not yet support encrypted skill access. Use the current staging API.');
  if (response.status === 401) throw new Error('The API key is invalid, expired, or revoked. Check this environment\'s API key.');
  if (!response.ok) throw new Error(`MyLister could not complete skill setup (HTTP ${response.status}).`);
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Unexpected skill setup response.');
  const result = await response.json() as any;
  if (result.success !== true || !result.data || typeof result.data !== 'object') throw new Error('Invalid skill setup response.');
  return result.data;
}

async function setupEncryption(): Promise<string> {
  try {
    if (!runtimeApiKey) throw new Error('Configure an API key in the host secret settings first.');
    const identity = await loadOrCreateIdentity(runtimeBaseUrl, runtimeApiKey);
    const result = await skillMetadata('enrollment', { publicKey: identity.publicKey });
    const context = await skillMetadata('context');
    if (context.encryption?.status === 'active' && context.encryption.installationId === identity.installationId) {
      return `✅ Encrypted skill access is active for ${runtimeApiEnvironment}. This installation has your account's existing access.`;
    }
    const approvalUrl = result.approvalUrl || context.approvalUrl;
    const instruction = typeof approvalUrl === 'string' && approvalUrl.startsWith('https://')
      ? `Open ${approvalUrl}` : 'Open MyLister Settings → API Keys';
    return `✅ This installation is ready for approval. ${instruction} and approve encrypted access for this API key.\nInstallation fingerprint: ${identity.installationId}\nAccess covers your account with your existing rights. After approval, run "show connection status".`;
  } catch (error) {
    return `❌ ${(error as Error).message.replaceAll(runtimeApiKey || '\u0000', '[redacted]')}`;
  }
}

async function connectionStatus(): Promise<string> {
  try {
    const context = await skillMetadata('context');
    const identity = await loadIdentity(runtimeBaseUrl, runtimeApiKey);
    const encryption = context.encryption || { status: 'none' };
    const matches = Boolean(identity && identity.installationId === encryption.installationId);
    return `✅ Environment: ${runtimeApiEnvironment}\nAPI: ${runtimeBaseUrl}\nAccount: ${context.userId}\nAPI key: ${context.apiKeyName || context.apiKeyId}\nEncrypted access: ${encryption.status}${matches ? ' (this installation)' : ''}\n${encryption.status === 'active' && matches ? 'Access: all account content, within your existing rights.' : 'Run "setup encryption" on this installation and approve it in API Keys.'}`;
  } catch (error) {
    return `❌ ${(error as Error).message.replaceAll(runtimeApiKey || '\u0000', '[redacted]')}`;
  }
}

export async function handleCommand(input: string): Promise<string> {
  if (/ml[irs]2_[A-Za-z0-9_-]{43}/i.test(input)) {
    return '❌ Keep integration keys out of commands and chat. Rotate any exposed key and set LISTER_STAGING_API_KEY in the host’s secret settings.';
  }
  if (isHelp(input) || /^connect skill$/i.test(input.trim())) return skillHelp;
  if (/^update skill$/i.test(input.trim())) return 'Run "node dist/index.js update skill" in a private local terminal to update a saved Windows task key. For host storage, update the host secret and restart. Keep keys out of chat.';
  if (/^pair skill$/i.test(input.trim())) return 'Run "node dist/index.js pair skill" in a private local terminal. Keep the key out of chat.';
  if (/^forget skill$/i.test(input.trim())) return 'Run "node dist/index.js forget skill" in your own Windows terminal to remove the saved key.';
  const taskRequest = /^(?:(?:show|read) selected tasks|(?:add|complete|retry) selected task)\b/i.test(input.trim());
  const priorityRequest = /^(?:show|read) my priorities\b/i.test(input.trim());
  if (process.env.LISTER_SKILL_STORAGE) {
    if (runtimeApiKey || process.env.LISTER_SKILL_STORAGE !== 'windows') {
      return '❌ Resolve conflicting Skill storage or key settings before continuing.';
    }
    if (taskRequest || priorityRequest) return windowsSelectedCommand(runtimeBaseUrl, input);
    if (parseIntent(input).intent === 'connection_status') return windowsStatus(runtimeBaseUrl);
    return '🔒 Unapproved lists stay locked. Run "show connection status" to check available actions.';
  }
  // A numbered destination only exists within a reusable key. Never send
  // that command to the account-wide priority view on another connection.
  const numberedPriorities = /^(?:show|read)\s+my\s+priorities\s+for\s+list\b/i.test(input.trim());
  if (taskRequest || numberedPriorities || (priorityRequest && /^mlr2_/i.test(runtimeApiKey))) return selectedCommand(runtimeBaseUrl, runtimeApiKey, input);
  const parsed = parseIntent(input);
  if (/^mlr2_/i.test(runtimeApiKey)) {
    if (parsed.intent === 'connection_status') return integrationStatus(runtimeBaseUrl, runtimeApiKey);
    return '🔒 ' + SELECTED_HELP;
  }
  if (isIntegrationKey(runtimeApiKey) && parsed.intent !== 'set_api_environment') {
    if (/^mls2_/i.test(runtimeApiKey)) {
      if (parsed.intent === 'connection_status') return skillStatus(runtimeBaseUrl, runtimeApiKey);
      return `🔒 ${PAIRED_LOCKED}`;
    }
    if (parsed.intent === 'connection_status') return integrationStatus(runtimeBaseUrl, runtimeApiKey);
    if (parsed.intent === 'set_api_key') return '❌ Configure LISTER_STAGING_API_KEY in the host’s secret settings. Then run "show connection status".';
    return `🔒 ${INTEGRATION_LOCKED}`;
  }

  switch (parsed.intent) {
    case 'setup_encryption':
      return setupEncryption();
    case 'connection_status':
      return connectionStatus();
    case 'add_item': {
      if (!parsed.entities.itemText) {
        return '❌ Please provide what to add (use quotes: "task name")';
      }
      let listName = parsed.entities.listName;
      if (!listName) {
        // Default to Quick Takes if no list specified
        listName = CONFIG.defaultListName;
      }
      const result = await resolveList(listName);
      if ('error' in result) return result.error;
      const addResult = await client.addItem(
        result.list.id,
        parsed.entities.itemText,
        parsed.entities.priority ?? false,
        {
          reminder: parsed.entities.reminder,
          notes: parsed.entities.notes,
          comments: parsed.entities.comments,
          project: parsed.entities.project,
        },
      );
      return formatResponse(addResult);
    }

    case 'get_items': {
      if (!parsed.entities.listName) {
        const result = await client.getLists();
        return formatResponse(result);
      }
      const result = await resolveList(parsed.entities.listName);
      if ('error' in result) return result.error;
      const itemsResult = await client.getItems(result.list.id, { includeArchived: parsed.entities.includeArchived });
      return formatResponse(itemsResult);
    }

    case 'get_priority': {
      const result = await client.getPriorityItems();
      return formatResponse(result);
    }

    case 'mark_done': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify which item to mark done (e.g., "mark item 123 done")';
      }
      const result = await client.updateItem(parsed.entities.itemId, { status: 'complete' });
      return formatResponse(result);
    }

    case 'remove_item': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify which item to remove (e.g., "remove item 123")';
      }
      const result = await client.deleteItem(parsed.entities.itemId);
      return formatResponse(result);
    }

    case 'update_item': {
      let itemId = parsed.entities.itemId;
      if (!itemId && parsed.entities.itemText && parsed.entities.listName && parsed.entities.priority) {
        const listResult = await resolveList(parsed.entities.listName);
        if ('error' in listResult) return listResult.error;
        const itemsResult = await client.getItems(listResult.list.id);
        if (!itemsResult.success || !Array.isArray(itemsResult.data)) {
          return `❌ Could not fetch items: ${itemsResult.message}`;
        }
        const searchText = parsed.entities.itemText.trim().toLowerCase();
        const item = itemsResult.data.find((candidate: any) => {
          const content = String(candidate.content ?? candidate.text ?? candidate.title ?? '').trim().toLowerCase();
          return content === searchText;
        });
        if (!item?.id) {
          return `❌ Item '${parsed.entities.itemText}' not found in '${parsed.entities.listName}' list`;
        }
        itemId = item.id;
      }

      if (!itemId) {
        return '❌ Please specify which item to update (e.g., "update item 123")';
      }
      const updates: Record<string, any> = {};
      if (parsed.entities.itemText && parsed.entities.itemId) updates.content = parsed.entities.itemText;
      if (parsed.entities.priority) updates.isPriority = true;
      if (parsed.entities.reminder) updates.reminder = parsed.entities.reminder;
      if (parsed.entities.project) updates.project = parsed.entities.project;
      const result = await client.updateItem(itemId, updates);
      return formatResponse(result);
    }

    case 'get_item': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify which item to show (e.g., "show item 123")';
      }
      const result = await client.getItem(parsed.entities.itemId);
      return formatResponse(result);
    }

    case 'export_item': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify which item to export (e.g., "export item 123 as html")';
      }
      const result = await client.exportItem(parsed.entities.itemId, {
        format: parsed.entities.format,
        theme: parsed.entities.theme,
      });
      return formatResponse(result);
    }

    case 'email_item': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify which item to email (e.g., "email item 123 to user@example.com")';
      }
      const resolvedRecipient = await resolveRecipientInput(parsed.entities.email, client);
      if (resolvedRecipient.error) return resolvedRecipient.error;
      const result = await client.emailItem(parsed.entities.itemId, {
        toEmail: resolvedRecipient.toEmail,
        theme: parsed.entities.theme,
      });
      return formatResponse(result);
    }

    case 'move_item': {
      if (!parsed.entities.itemId || !parsed.entities.listName) {
        return '❌ Please specify item and target list (e.g., "move item 123 to my work list")';
      }
      const result = await resolveList(parsed.entities.listName);
      if ('error' in result) return result.error;
      const moveResult = await client.moveItem(parsed.entities.itemId, result.list.id);
      return formatResponse(moveResult);
    }

    case 'add_note': {
      if (!parsed.entities.itemId || !parsed.entities.note) {
        return '❌ Please specify item and note (e.g., "note for item 123: \\"remember to call back\\"")';
      }
      const result = await client.addNote(parsed.entities.itemId, parsed.entities.note);
      return formatResponse(result);
    }

    case 'reorder_notes': {
      if (!parsed.entities.itemId || !parsed.entities.noteIds?.length) {
        return '❌ Please specify an item ID and note IDs in the desired order';
      }
      const result = await client.reorderNotes(parsed.entities.itemId, parsed.entities.noteIds);
      return formatResponse(result);
    }

    case 'add_item_comment': {
      if (!parsed.entities.itemId || !parsed.entities.note) {
        return '❌ Please specify item and comment (e.g., "comment on item 123: \\"looks good\\"")';
      }
      const result = await client.addItemComment(parsed.entities.itemId, parsed.entities.note);
      return formatResponse(result);
    }

    case 'get_item_comments': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify an item ID (e.g., "show comments for item 123")';
      }
      const result = await client.getItemComments(parsed.entities.itemId);
      return formatResponse(result);
    }

    case 'update_item_comment': {
      if (!parsed.entities.itemId || !parsed.entities.commentId || !parsed.entities.note) {
        return '❌ Please specify item ID, comment ID, and new text';
      }
      const result = await client.updateItemComment(parsed.entities.itemId, parsed.entities.commentId, parsed.entities.note);
      return formatResponse(result);
    }

    case 'delete_item_comment': {
      if (!parsed.entities.itemId || !parsed.entities.commentId) {
        return '❌ Please specify item ID and comment ID';
      }
      const result = await client.deleteItemComment(parsed.entities.itemId, parsed.entities.commentId);
      return formatResponse(result);
    }

    case 'add_note_comment': {
      if (!parsed.entities.itemId || !parsed.entities.noteId || !parsed.entities.note) {
        return '❌ Please specify item, note, and comment text';
      }
      const result = await client.addNoteComment(parsed.entities.itemId, parsed.entities.noteId, parsed.entities.note);
      return formatResponse(result);
    }

    case 'get_note_comments': {
      if (!parsed.entities.itemId || !parsed.entities.noteId) {
        return '❌ Please specify item ID and note ID';
      }
      const result = await client.getNoteComments(parsed.entities.itemId, parsed.entities.noteId);
      return formatResponse(result);
    }

    case 'update_note_comment': {
      if (!parsed.entities.itemId || !parsed.entities.noteId || !parsed.entities.commentId || !parsed.entities.note) {
        return '❌ Please specify item ID, note ID, comment ID, and new text';
      }
      const result = await client.updateNoteComment(parsed.entities.itemId, parsed.entities.noteId, parsed.entities.commentId, parsed.entities.note);
      return formatResponse(result);
    }

    case 'delete_note_comment': {
      if (!parsed.entities.itemId || !parsed.entities.noteId || !parsed.entities.commentId) {
        return '❌ Please specify item ID, note ID, and comment ID';
      }
      const result = await client.deleteNoteComment(parsed.entities.itemId, parsed.entities.noteId, parsed.entities.commentId);
      return formatResponse(result);
    }

    case 'upload_attachment': {
      if (!parsed.entities.itemId || !parsed.entities.filePath) {
        return '❌ Please specify a file path and item ID (e.g., "attach file C:\\docs\\plan.pdf to item 123")';
      }
      const result = await client.uploadAttachment(parsed.entities.itemId, parsed.entities.filePath);
      return formatResponse(result);
    }

    case 'delete_attachment': {
      if (!parsed.entities.itemId || !parsed.entities.attachmentId) {
        return '❌ Please specify attachment ID and item ID';
      }
      const result = await client.deleteAttachment(parsed.entities.itemId, parsed.entities.attachmentId);
      return formatResponse(result);
    }

    case 'delete_item_image': {
      if (!parsed.entities.itemId) {
        return '❌ Please specify which item image to delete';
      }
      const result = await client.deleteItemImage(parsed.entities.itemId);
      return formatResponse(result);
    }

    case 'upload_image': {
      if (!parsed.entities.filePath) {
        return '❌ Please specify an image file path';
      }
      let listId: string | undefined;
      if (parsed.entities.listName && !parsed.entities.itemId) {
        const listResult = await resolveList(parsed.entities.listName);
        if ('error' in listResult) return listResult.error;
        listId = listResult.list.id;
      }
      const result = await client.uploadImage(parsed.entities.filePath, {
        listId,
        itemId: parsed.entities.itemId,
        description: parsed.entities.description,
      });
      return formatResponse(result);
    }

    case 'upload_voice': {
      if (!parsed.entities.filePath) {
        return '❌ Please specify a voice file path';
      }
      let listId: string | undefined;
      if (parsed.entities.listName && !parsed.entities.itemId) {
        const listResult = await resolveList(parsed.entities.listName);
        if ('error' in listResult) return listResult.error;
        listId = listResult.list.id;
      }
      const result = await client.uploadVoice(parsed.entities.filePath, {
        duration: parsed.entities.duration,
        transcribe: parsed.entities.transcribe,
        listId,
        itemId: parsed.entities.itemId,
      });
      return formatResponse(result);
    }

    case 'file_url': {
      if (!parsed.entities.fileKey) {
        return '❌ Please specify a file key';
      }
      const result = await client.getFileUrl(parsed.entities.fileKey, parsed.entities.expiresIn);
      return formatResponse(result);
    }

    case 'api_health':
      return formatResponse(await client.getApiStatus('health'));

    case 'api_version':
      return formatResponse(await client.getApiStatus('version'));

    case 'set_api_environment': {
      if (parsed.entities.apiBaseUrl) {
        return switchApiEnvironment(parsed.entities.apiBaseUrl, 'using custom API URL');
      }

      const target = parsed.entities.apiEnvironment;
      if (!target) {
        return '❌ Please specify "production", "staging", or a full API URL (for example, "set API base URL to https://...").';
      }

      const configuredUrl = getConfiguredApiBaseUrl(target);
      if (!configuredUrl) {
        if (target === 'staging') {
          return '❌ No staging API URL configured. Set LISTER_STAGING_BASE_URL and retry with "set API base URL to ...".';
        }
        return `❌ The ${target} API URL is not configured in environment variables.`;
      }

      return switchApiEnvironment(configuredUrl, `for ${target}`);
    }

    case 'set_api_key': {
      if (!parsed.entities.apiKey) {
        return '❌ Configure the API key through the host secret settings, then run "setup encryption".';
      }
      return setRuntimeApiKey(parsed.entities.apiKey, parsed.entities.apiEnvironment);
    }

    case 'export_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to export (e.g., "export my today list as html")';
      }
      const result = await resolveList(parsed.entities.listName);
      if ('error' in result) return result.error;
      const exportResult = await client.exportList(result.list.id, {
        format: parsed.entities.format,
        theme: parsed.entities.theme,
        includeArchived: parsed.entities.includeArchived,
      });
      return formatResponse(exportResult);
    }

    case 'export_priority': {
      const result = await client.exportPriorityItems({
        format: parsed.entities.format,
        theme: parsed.entities.theme,
        includeArchived: parsed.entities.includeArchived,
      });
      return formatResponse(result);
    }

    case 'email_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to email (e.g., "email my today list to user@example.com")';
      }
      const result = await resolveList(parsed.entities.listName);
      if ('error' in result) return result.error;
      const resolvedRecipient = await resolveRecipientInput(parsed.entities.email, client);
      if (resolvedRecipient.error) return resolvedRecipient.error;
      const emailResult = await client.emailList(result.list.id, {
        toEmail: resolvedRecipient.toEmail,
        theme: parsed.entities.theme,
        includeArchived: parsed.entities.includeArchived,
      });
      return formatResponse(emailResult);
    }

    case 'email_priority': {
      const resolvedRecipient = await resolveRecipientInput(parsed.entities.email, client);
      if (resolvedRecipient.error) return resolvedRecipient.error;
      const result = await client.emailPriorityItems({
        toEmail: resolvedRecipient.toEmail,
        theme: parsed.entities.theme,
        includeArchived: parsed.entities.includeArchived,
      });
      return formatResponse(result);
    }

    case 'create_list': {
      if (!parsed.entities.listName) {
        return '❌ Please provide a name for the new list (e.g., "create a new list called Projects")';
      }
      const cResult = await client.createList(parsed.entities.listName, parsed.entities.listType);
      return formatResponse(cResult);
    }

    case 'delete_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to delete (e.g., "delete my old list")';
      }
      const allLists = await client.getLists();
      if (!allLists.success || !Array.isArray(allLists.data)) {
        return `❌ Could not fetch lists: ${allLists.message}`;
      }
      const targetList = findListByName(allLists.data, parsed.entities.listName);
      if (!targetList) {
        const names = allLists.data.map((l: any) => l.name).join(', ');
        return `❌ List '${parsed.entities.listName}' not found. Available: ${names}`;
      }
      const dResult = await client.deleteList(targetList.id, parsed.entities.forceDelete);
      return formatResponse(dResult);
    }

    case 'search': {
      if (!parsed.entities.searchQuery) {
        return '❌ Please provide a search query (e.g., "search for meeting" or "find contract")';
      }
      const sResult = await client.search(parsed.entities.searchQuery, {
        limit: parsed.entities.searchLimit,
        includeArchived: parsed.entities.includeArchived,
        includeNotes: parsed.entities.includeNotes,
      });
      return formatResponse(sResult);
    }

    case 'list_summary': {
      const sumResult = await client.getListsSummary({ includeArchived: parsed.entities.includeArchived });
      if (!sumResult.success) return formatResponse(sumResult);
      if (Array.isArray(sumResult.data)) {
        let msg = `📋 **Lists Summary**\n`;
        msg += sumResult.data.map((s: any) => {
          const nm = s.name || 'Untitled';
          const tot = s.totalItems ?? s.itemCount ?? '?';
          const done = s.completedCount ?? s.completedItems ?? s.doneCount ?? 0;
          return `• **${nm}**: ${tot} items (${done} done)`;
        }).join('\n');
        return msg;
      }
      return formatResponse(sumResult);
    }

    case 'archive_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to archive (e.g., "archive my old project list")';
      }
      const arList = await resolveList(parsed.entities.listName);
      if ('error' in arList) return arList.error;
      const arResult = await client.archiveList(arList.list.id, true);
      return formatResponse(arResult);
    }

    case 'unarchive_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to unarchive (e.g., "unarchive my project list")';
      }
      const uList = await resolveList(parsed.entities.listName);
      if ('error' in uList) return uList.error;
      const uResult = await client.archiveList(uList.list.id, false);
      return formatResponse(uResult);
    }

    case 'share_list': {
      if (!parsed.entities.listName || !parsed.entities.userId) {
        return '❌ Please specify the list and user to share with (e.g., "share my work list with user@example.com as edit")';
      }
      const shList = await resolveList(parsed.entities.listName);
      if ('error' in shList) return shList.error;
      const shResult = await client.shareList(shList.list.id, parsed.entities.userId, parsed.entities.permission ?? 'edit');
      return formatResponse(shResult);
    }

    case 'list_users': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list (e.g., "list users for my work list")';
      }
      const luList = await resolveList(parsed.entities.listName);
      if ('error' in luList) return luList.error;
      const luResult = await client.getListUsers(luList.list.id);
      return formatResponse(luResult);
    }

    case 'remove_list_user': {
      if (!parsed.entities.listName || !parsed.entities.userId) {
        return '❌ Please specify the list and user to remove (e.g., "remove user@example.com from my work list")';
      }
      const rmList = await resolveList(parsed.entities.listName);
      if ('error' in rmList) return rmList.error;
      const rmResult = await client.removeListUser(rmList.list.id, parsed.entities.userId);
      return formatResponse(rmResult);
    }

    case 'update_note': {
      if (!parsed.entities.itemId || !parsed.entities.noteId || !parsed.entities.note) {
        return '❌ Please specify item ID, note ID, and new text (e.g., "update note for item abc note xyz: new text")';
      }
      const unResult = await client.updateNote(parsed.entities.itemId, parsed.entities.noteId, parsed.entities.note);
      return formatResponse(unResult);
    }

    case 'delete_note': {
      if (!parsed.entities.itemId || !parsed.entities.noteId) {
        return '❌ Please specify item ID and note ID (e.g., "delete note for item abc note xyz")';
      }
      const dnResult = await client.deleteNote(parsed.entities.itemId, parsed.entities.noteId);
      return formatResponse(dnResult);
    }

    case 'update_list_user': {
      if (!parsed.entities.listName || !parsed.entities.userId || !parsed.entities.permission) {
        return '❌ Please specify the list, user, and permission (e.g., "set user user@example.com permission on my work list to edit")';
      }
      const uluList = await resolveList(parsed.entities.listName);
      if ('error' in uluList) return uluList.error;
      const uluResult = await client.updateListUser(uluList.list.id, parsed.entities.userId, parsed.entities.permission);
      return formatResponse(uluResult);
    }

    case 'reorder_lists': {
      if (!(parsed.entities as any).listIds || !Array.isArray((parsed.entities as any).listIds)) {
        return '❌ Please specify list IDs to reorder (e.g., "reorder lists id1 id2 id3")';
      }
      const rlResult = await client.reorderLists((parsed.entities as any).listIds as string[]);
      return formatResponse(rlResult);
    }

    case 'reorder_items': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to reorder items in (e.g., "reorder items in my today list")';
      }
      const riList = await resolveList(parsed.entities.listName);
      if ('error' in riList) return riList.error;
      const itemIds = (parsed.entities as any).itemIds as string[] | undefined;
      if (!itemIds || itemIds.length === 0) {
        return '❌ Please specify item IDs to reorder';
      }
      const riResult = await client.reorderItems(riList.list.id, itemIds);
      return formatResponse(riResult);
    }

    case 'move_completed': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list (e.g., "move completed to bottom of my today list")';
      }
      const mcList = await resolveList(parsed.entities.listName);
      if ('error' in mcList) return mcList.error;
      const mcResult = await client.moveCompletedItems(mcList.list.id);
      return formatResponse(mcResult);
    }

    case 'update_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list to update (e.g., "rename my today list \"New Name\"")';
      }
      const ulList = await resolveList(parsed.entities.listName);
      if ('error' in ulList) return ulList.error;
      const updates: Record<string, any> = {};
      if (parsed.entities.itemText) updates.name = parsed.entities.itemText;
      if (parsed.entities.listType) updates.type = parsed.entities.listType;
      const ulResult = await client.updateList(ulList.list.id, updates);
      return formatResponse(ulResult);
    }

    case 'get_list': {
      if (!parsed.entities.listName) {
        return '❌ Please specify which list (e.g., "show my today list details")';
      }
      const glList = await resolveList(parsed.entities.listName);
      if ('error' in glList) return glList.error;
      const glResult = await client.getListItem(glList.list.id);
      return formatResponse(glResult);
    }

    default:
      return `❓ I didn't understand that. Try commands like:\n` +
        `• Add "call Notary" to my today list\n` +
        `• Get priority items\n` +
        `• Mark item 123 as done\n` +
        `• Remove item 456\n` +
        `• Export my today list as html\n` +
        `• Switch to production (or set staging)\n` +
        `• Search for meeting\n` +
        `• Setup encryption\n` +
        `• Show connection status\n` +
        `• List summary\n` +
        `• Archive my old project list\n` +
        `• Share my work list with user@example.com as edit\n` +
        `• Update note for item abc note xyz: new text`;
  }
}

// ─── CLI Entry Point ─────────────────────────────────────────────────────────
if (cliInput !== undefined) {
  const input = cliInput;
  if (/^(connect|update|pair|forget) skill$/i.test(input.trim())) {
    const action = /^connect/i.test(input.trim()) ? connectInTerminal : /^update/i.test(input.trim()) ? updateInTerminal
      : /^forget/i.test(input.trim()) ? forgetInTerminal : pairInTerminal;
    action(runtimeBaseUrl).then(result => {
      console.log(result);
      if (!result.startsWith('✅')) process.exitCode = 1;
    }).catch(() => { console.error('Could not complete the Skill connection request.'); process.exitCode = 1; });
  } else handleCommand(input).then(result => {
    console.log(result);
    if (/^(?:❌|🔒|❓)/u.test(result)) process.exitCode = 1;
  }).catch(() => {
    console.error('Could not complete the Skill command.');
    process.exitCode = 1;
  });
}

export default handleCommand;
