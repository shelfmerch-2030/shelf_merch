import { parse } from 'csv-parse/sync';
import * as XLSX from 'xlsx';
import { inflateRawSync } from 'node:zlib';
import { Contact } from '../contacts/contact.model.js';
import { ImportJob } from './importJob.model.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const FIELD_ALIASES = {
  name: ['name', 'full name', 'employee name', 'contact name', 'display name'],
  email: ['email', 'email address', 'work email', 'e mail', 'mail'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'contact number', 'cell'],
  department: ['department', 'dept', 'team', 'division'],
  employeeCode: ['employeecode', 'employee code', 'employee id', 'emp id', 'emp code', 'staff id'],
  addressLine1: ['address', 'address line 1', 'address1', 'street', 'street address', 'home address', 'line1'],
  addressLine2: ['address line 2', 'address2', 'line2', 'apt', 'suite', 'unit'],
  city: ['city', 'town'],
  state: ['state', 'province', 'region'],
  pincode: ['pincode', 'pin code', 'zip', 'zip code', 'postal code', 'postcode'],
  country: ['country', 'nation'],
};

const IMPORT_FIELDS = Object.keys(FIELD_ALIASES);

function normalizeKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
}

function isExcelFile(fileName) {
  return /\.(xlsx|xls)$/i.test(fileName ?? '');
}

function parseImportRows(buffer, fileName, maxRows) {
  if (isExcelFile(fileName)) {
    const workbook = XLSX.read(buffer, { type: 'buffer', ...(maxRows ? { sheetRows: maxRows + 2 } : {}) });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    if (!sheet) return [];
    if (maxRows && sheet['!ref'] && XLSX.utils.decode_range(sheet['!ref']).e.c >= 100) {
      throw new Error('Spreadsheet column limit');
    }
    return XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });
  }
  return parse(buffer, {
    columns: true,
    skip_empty_lines: true,
    trim: true,
    bom: true,
    ...(maxRows ? { to: maxRows + 1 } : {}),
  });
}

function validateXlsxArchive(buffer) {
  // The workbook parser inflates every ZIP member. Check the actual expanded
  // sizes first, including streams whose headers understate their size.
  const end = buffer.lastIndexOf(Buffer.from('504b0506', 'hex'));
  const invalid = () => new Error('Invalid or oversized XLSX archive');
  if (end < 0 || end + 22 > buffer.length || buffer.readUInt32LE(end + 4) !== 0) throw invalid();
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  let remaining = 32 * 1024 * 1024;
  let hasWorkbook = false;
  let hasXlsxType = false;
  if (count !== buffer.readUInt16LE(end + 8) || count > 512 ||
      cursor + buffer.readUInt32LE(end + 12) !== end) throw invalid();
  for (let entry = 0; entry < count; entry++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const compressed = buffer.readUInt32LE(cursor + 20);
    const expanded = buffer.readUInt32LE(cursor + 24);
    const local = buffer.readUInt32LE(cursor + 42);
    if (local + 30 > cursor || buffer.readUInt32LE(local) !== 0x04034b50 || expanded > remaining) throw invalid();
    const method = buffer.readUInt16LE(local + 8);
    const flags = buffer.readUInt16LE(local + 6);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength);
    const localNameLength = buffer.readUInt16LE(local + 26);
    const data = local + 30 + localNameLength + buffer.readUInt16LE(local + 28);
    if (localNameLength !== nameLength || !name.equals(buffer.subarray(local + 30, local + 30 + localNameLength))) throw invalid();
    const localSize = buffer.readUInt32LE(local + 18);
    const localExpanded = buffer.readUInt32LE(local + 22);
    if (data + compressed > cursor || method !== buffer.readUInt16LE(cursor + 10) ||
        (flags & 0x2041) || (localSize !== compressed && (!(flags & 8) || localSize !== 0)) ||
        (localExpanded !== expanded && (!(flags & 8) || localExpanded !== 0))) throw invalid();
    let content = buffer.subarray(data, data + compressed);
    if (method === 8) {
      const stream = inflateRawSync(content, { maxOutputLength: Math.max(1, expanded), info: true });
      if (stream.buffer.length !== expanded || stream.engine.bytesWritten !== compressed) throw invalid();
      content = stream.buffer;
    } else if (method !== 0 || compressed !== expanded || (flags & 8)) throw invalid();
    const part = name.toString('utf8');
    if (part === 'xl/workbook.xml') hasWorkbook = true;
    if (part === '[Content_Types].xml') {
      hasXlsxType = /\bContentType\s*=\s*(['"])application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet\.main\+xml\1/.test(content.toString('utf8'));
    }
    remaining -= expanded;
    cursor += 46 + nameLength + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
  }
  if (cursor !== end || !hasXlsxType || !hasWorkbook) throw invalid();
}

export function parseContactImportPreview(buffer, fileName, maxRows = 1000) {
  const extension = String(fileName).toLowerCase().split('.').pop();
  const magic = buffer.subarray(0, 8).toString('hex');
  if (!['csv', 'xlsx', 'xls'].includes(extension) ||
      (extension === 'xlsx' && !magic.startsWith('504b0304')) ||
      (extension === 'xls' && magic !== 'd0cf11e0a1b11ae1')) throw new Error('Unsupported spreadsheet format');
  if (extension === 'csv' && /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(new TextDecoder('utf-8', { fatal: true }).decode(buffer))) {
    throw new Error('Unsupported CSV encoding');
  }
  if (extension === 'xlsx') validateXlsxArchive(buffer);
  const rows = parseImportRows(buffer, fileName, maxRows);
  if (!rows.length || rows.length > maxRows) throw new Error('Spreadsheet row limit');
  const columns = resolveColumns(Object.keys(rows[0]));
  if ((!columns.name && !columns.nameParts) || !columns.email) throw new Error('Name and email headers are required');
  return rows.map((row, index) => ({
    line: index + 2,
    ...Object.fromEntries(['name', 'email', 'phone', 'department', 'employeeCode'].map(field => [field, pickField(row, columns, field)])),
    address: buildAddress(row, columns) || undefined,
  }));
}

function resolveColumns(headers) {
  const byKey = new Map(headers.map((h) => [normalizeKey(h), h]));
  const resolved = {};

  for (const field of IMPORT_FIELDS) {
    for (const alias of FIELD_ALIASES[field] ?? []) {
      const col = byKey.get(normalizeKey(alias));
      if (col) {
        resolved[field] = col;
        break;
      }
    }
  }

  const first = byKey.get('first name') ?? byKey.get('firstname');
  const last = byKey.get('last name') ?? byKey.get('lastname');
  if (!resolved.name && first) {
    resolved.nameParts = { first, last: last ?? '' };
  }

  return resolved;
}

function pickField(row, cols, field) {
  if (field === 'name' && cols.nameParts) {
    return [row[cols.nameParts.first], row[cols.nameParts.last]].filter(Boolean).join(' ').trim();
  }
  const col = cols[field];
  if (!col) return '';
  return String(row[col] ?? '').trim();
}

function buildAddress(row, cols) {
  const line1 = pickField(row, cols, 'addressLine1');
  const line2 = pickField(row, cols, 'addressLine2');
  const city = pickField(row, cols, 'city');
  const state = pickField(row, cols, 'state');
  const pincode = pickField(row, cols, 'pincode');
  const country = pickField(row, cols, 'country') || 'IN';
  if (!line1 && !line2 && !city && !state && !pincode) return null;
  return { line1, line2, city, state, pincode, country };
}

/**
 * §7.7 CSV/Excel import worker logic. Pure function of (tenantId, jobId) so it can
 * run from the BullMQ worker process or inline as a fallback.
 */
export async function processCsvImport({ tenantId, jobId }) {
  const job = await ImportJob.findOne({ _id: jobId, tenantId }).select('+csv');
  if (!job) throw new Error(`Import job ${jobId} not found`);

  job.status = 'processing';
  await job.save();

  try {
    const rows = parseImportRows(job.csv, job.fileName);
    const headers = rows.length ? Object.keys(rows[0]) : [];
    const cols = resolveColumns(headers);

    const errors = [];
    const seenEmails = new Set();
    let validCount = 0;

    for (const [index, row] of rows.entries()) {
      const rowNum = index + 2; // 1-based + header row
      const name = pickField(row, cols, 'name');
      const email = pickField(row, cols, 'email').toLowerCase();

      if (!name) {
        errors.push({ row: rowNum, message: 'Missing name' });
        continue;
      }
      if (!email || !EMAIL_RE.test(email)) {
        errors.push({ row: rowNum, message: `Invalid email "${email ?? ''}"` });
        continue;
      }
      if (seenEmails.has(email)) {
        errors.push({ row: rowNum, message: `Duplicate email "${email}" within file — skipped` });
        continue;
      }
      seenEmails.add(email);

      const update = {
        name,
        phone: pickField(row, cols, 'phone'),
        department: pickField(row, cols, 'department'),
        employeeCode: pickField(row, cols, 'employeeCode'),
        source: 'csv',
        // Soft-deleted contacts are hidden from list queries; clear on upsert so
        // re-importing the same email restores the row instead of E11000.
        deletedAt: null,
      };
      const address = buildAddress(row, cols);
      if (address) update.address = address;

      await Contact.updateOne(
        { tenantId, email },
        {
          $set: update,
          $setOnInsert: { tenantId, email },
        },
        { upsert: true, includeDeleted: true },
      );
      validCount += 1;
    }

    job.totalRows = rows.length;
    job.validCount = validCount;
    job.errorCount = errors.length;
    job.errors = errors.slice(0, 100); // cap stored errors
    job.status = 'done';
    job.csv = undefined;
    await job.save();

    return job;
  } catch (err) {
    job.status = 'failed';
    job.errors = [{ row: 0, message: err.message }];
    await job.save();
    throw err;
  }
}
