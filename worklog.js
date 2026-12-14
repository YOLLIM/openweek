// 계약외 업무일지: 계약에 없는 사업장 작업을 날짜 · 시간 · 내용으로 기록하는 게시판.
// 사용자 관리에서 [계약외 사업장 관리 권한]이 체크된 사용자만 볼 수 있고,
// 사업장은 사업장 관리(네트워크부문 · ITOA)에서 [계약외 사업장]으로 체크한 곳만 고를 수 있다.
// data/worklog.json = { lastNo, entries: [{ id, no, site, siteName, category, date, start, end, minutes, workers, workerIds, workersExtra,
//   requester, reqMethod, reqDate, content, note, images, files, by, created, updated }] }
// content 안의 [[img:<id>]] · [[img:<id>|<너비px>]] 는 작업내용에 붙여 넣은 그림 자리 (너비는 사용자가 조절한 크기). 그림 · 첨부파일은 data/worklog/<글 id>/<파일 id>
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_CONTENT = 20000, MAX_SHORT = 100;
const MAX_FILES = 10, MAX_IMAGES = 30, MAX_FILE = 10 * 1024 * 1024, MAX_UPLOAD = 14 * 1024 * 1024;   // 한 번 저장할 때 새로 올리는 합계
const BLOCKED = /\.(exe|bat|cmd|com|msi|scr|ps1|vbs|vbe|js|jse|wsf|wsh|hta|cpl|jar|lnk|reg|dll)$/i;
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const OTHER_TYPES = { '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.ppt': 'application/vnd.ms-powerpoint', '.hwp': 'application/x-hwp', '.csv': 'text/csv; charset=utf-8' };
const typeOf = name => { const ext = path.extname(name).toLowerCase(); return IMAGE_TYPES[ext] || OTHER_TYPES[ext] || 'application/octet-stream'; };
// 작업 유형 · 요청 방법
const TYPES = ['네트워크', 'OA'];
const METHODS = ['메일', '전화', '메신저', '구두', '방문', '공문', '기타'];
const IMG_TOKEN = /\[\[img:([\w-]{1,24})(?:\|(\d{1,4}))?\]\]/g;

function createWorklog(dataDir) {
  const FILE = path.join(dataDir, 'worklog.json');
  const FILE_DIR = path.join(dataDir, 'worklog');
  let entries = [], lastNo = 0;
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); entries = d.entries || []; lastNo = d.lastNo || 0; } catch { /* 처음 */ }
  lastNo = Math.max(lastNo, ...entries.map(e => e.no || 0));
  const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify({ lastNo, entries }, null, 1)); fs.renameSync(FILE + '.tmp', FILE); };
  const fail = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  const toMin = t => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; };
  const newId = () => crypto.randomBytes(6).toString('hex');
  const dirOf = eid => path.join(FILE_DIR, eid);

  // 고를 수 있는 사업장: [{ key: 'net:<id>' | 'itoa:<id>', name, dept, active, members: [{ empNo, name }] }]
  // members = 사업장 관리에서 그 사업장 담당자로 지정된 사용자 (사용 중인 계정만)
  function sitesOf(db, roster = []) {
    const out = [];
    const who = new Map(roster.filter(u => u.active !== false).map(u => [u.empNo, u.name]));
    const add = (dept, groups, sites, label) => {
      for (const g of groups || []) for (const s of (sites || []).filter(x => x.groupId === g.id && x.extra)) {
        out.push({ key: `${dept}:${s.id}`, name: label(g, s), dept, active: s.active !== false, members: (s.assignees || []).filter(e => who.has(e)).map(e => ({ empNo: e, name: who.get(e) })) });
      }
    };
    add('net', db.groups, db.sites, (g, s) => (g.name === s.name ? s.name : `${g.name} ${s.name}`));
    add('itoa', db.itoa?.groups, db.itoa?.sites, (g, s) => (g.name === s.name ? s.name : `${g.name}_${s.name}`));
    return out;
  }

  // 올린 파일 검사 → [{ name, buf, ref }]
  function readUploads(list, imagesOnly) {
    if (!Array.isArray(list)) return [];
    return list.map(f => {
      const name = path.basename(String(f.name || 'file')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
      if (BLOCKED.test(name)) fail(`실행 파일은 첨부할 수 없습니다: ${name}`);
      if (imagesOnly && !IMAGE_TYPES[path.extname(name).toLowerCase()]) fail(`작업내용에는 그림(png · jpg · gif · webp · bmp)만 붙여 넣을 수 있습니다: ${name}`);
      const buf = Buffer.from(String(f.data || ''), 'base64');
      if (!buf.length) fail(`빈 파일입니다: ${name}`);
      if (buf.length > MAX_FILE) fail(`파일 하나는 10MB까지 올릴 수 있습니다: ${name}`);
      return { name, buf, ref: String(f.ref || '') };
    });
  }
  const writeFile = (eid, { name, buf }) => {
    fs.mkdirSync(dirOf(eid), { recursive: true });
    const id = newId();
    fs.writeFileSync(path.join(dirOf(eid), id), buf);
    return { id, name, size: buf.length, type: typeOf(name) };
  };
  const removeFile = (eid, fid) => fs.rmSync(path.join(dirOf(eid), fid), { force: true });

  // 입력 검사 → 저장할 값 (파일 제외)
  function clean(b, db, roster, prev) {
    const sites = sitesOf(db, roster);
    const site = sites.find(s => s.key === b.site);
    // 고칠 때는 이미 계약외에서 빠진 사업장이어도 그대로 둘 수 있게
    if (!site && !(prev && prev.site === b.site)) fail('사업장을 고르세요. (사업장 관리에서 계약외 사업장으로 체크된 곳만 고를 수 있습니다)');
    const date = str(b.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) fail('작업일자를 입력하세요.');
    const start = str(b.start, 5), end = str(b.end, 5);
    const s = toMin(start), e = toMin(end);
    if (s === null || e === null) fail('작업 시작 · 종료 시간을 입력하세요.');
    if (s === e) fail('시작 시간과 종료 시간이 같습니다.');
    const category = str(b.category, 20);
    if (!TYPES.includes(category)) fail('작업 유형을 고르세요.');
    // 요청 근거: 요청 방법 · 요청일 (비워도 됨)
    const reqMethod = str(b.reqMethod, 20);
    if (reqMethod && !METHODS.includes(reqMethod)) fail('요청 방법을 목록에서 고르세요.');
    const reqDate = str(b.reqDate, 10);
    if (reqDate && (!/^\d{4}-\d{2}-\d{2}$/.test(reqDate) || isNaN(Date.parse(reqDate)))) fail('요청일 형식이 올바르지 않습니다.');
    // 작업자: 그 사업장 담당자 중에서 고른 사람 + 직접 적은 이름
    const members = site ? site.members : [];
    const workerIds = [...new Set((Array.isArray(b.workerIds) ? b.workerIds : []).map(String))].filter(x => members.some(m => m.empNo === x) || prev?.workerIds?.includes(x)).slice(0, 30);
    const nameOf = x => members.find(m => m.empNo === x)?.name || roster.find(u => u.empNo === x)?.name || '';
    const extra = str(b.workersExtra, MAX_SHORT);
    const workers = [...workerIds.map(nameOf).filter(Boolean), ...(extra ? [extra] : [])].join(', ');
    return {
      site: b.site, siteName: site ? site.name : prev.siteName, category, reqMethod, reqDate,
      date, start, end, minutes: e > s ? e - s : e + 1440 - s,   // 종료가 시작보다 이르면 다음 날 끝난 작업
      workers, workerIds, workersExtra: extra, requester: str(b.requester, MAX_SHORT), note: str(b.note, 1000),
    };
  }

  // 작업내용 · 그림 · 첨부파일 저장. x = 저장할 글 (새 글이면 아직 files 없음)
  function applyFiles(x, b) {
    const newImgs = readUploads(b.newImages, true), newFiles = readUploads(b.newFiles, false);
    if ([...newImgs, ...newFiles].reduce((a, f) => a + f.buf.length, 0) > MAX_UPLOAD) fail('한 번에 올리는 그림 · 첨부파일은 합쳐서 14MB까지입니다. 나눠서 저장하세요.');
    const keep = new Set(Array.isArray(b.keepFiles) ? b.keepFiles.map(String) : []);
    const oldFiles = x.files || [], oldImgs = x.images || [];
    const files = oldFiles.filter(f => keep.has(f.id));
    if (files.length + newFiles.length > MAX_FILES) fail(`첨부파일은 ${MAX_FILES}개까지 올릴 수 있습니다.`);
    let content = String(b.content ?? '').replace(/\r\n/g, '\n').slice(0, MAX_CONTENT);
    // 새 그림: 작업내용의 [[img:<ref>]] 자리에 넣는다 (자리가 없는 그림은 버림)
    const refs = new Set([...content.matchAll(IMG_TOKEN)].map(m => m[1]));
    if (!content.replace(IMG_TOKEN, '').trim() && !refs.size) fail('작업내용을 입력하세요.');
    const images = oldImgs.filter(f => refs.has(f.id));
    const map = {};
    for (const f of newImgs) if (f.ref && refs.has(f.ref) && !map[f.ref]) { if (images.length >= MAX_IMAGES) fail(`작업내용에는 그림을 ${MAX_IMAGES}개까지 넣을 수 있습니다.`); const saved = writeFile(x.id, f); images.push(saved); map[f.ref] = saved.id; }
    const size = w => (w && +w >= 40 ? `|${Math.min(+w, 4000)}` : '');
    content = content.replace(IMG_TOKEN, (m, id, w) => map[id] ? `[[img:${map[id]}${size(w)}]]` : images.some(f => f.id === id) ? `[[img:${id}${size(w)}]]` : '').trim();
    if (!content.replace(IMG_TOKEN, '').trim() && !images.length) fail('작업내용을 입력하세요.');
    for (const f of newFiles) files.push(writeFile(x.id, f));
    // 빠진 그림 · 파일은 지운다
    [...oldFiles.filter(f => !files.includes(f)), ...oldImgs.filter(f => !images.includes(f))].forEach(f => removeFile(x.id, f.id));
    x.content = content; x.images = images; x.files = files;
  }

  // 월간 내역서 (내부관리용): month = 'YYYY-MM', siteKey = '' 이면 전체 사업장
  async function monthXlsx(month, siteKey, sites) {
    const ExcelJS = require('exceljs');
    const { imgSize, fit } = require('./imgsize.js');
    const nameOf = e => sites.find(x => x.key === e.site)?.name || e.siteName || '';
    const rows = entries.filter(e => e.date.startsWith(month) && (!siteKey || e.site === siteKey))
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'ko') || a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    const H = m => Math.round(m / 6) / 10;
    const text = c => String(c || '').replace(IMG_TOKEN, '[그림]').replace(/\n{3,}/g, '\n\n').trim();
    const wb = new ExcelJS.Workbook();
    const thin = { style: 'thin', color: { argb: 'FFBFBFBF' } };
    const box = c => { c.border = { top: thin, left: thin, bottom: thin, right: thin }; };
    const headRow = r => r.eachCell(c => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F5F66' } }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; box(c); });
    const siteLabel = siteKey ? nameOf({ site: siteKey }) : '전체 사업장';

    // 1. 요약
    const ws = wb.addWorksheet('요약');
    ws.columns = [{ width: 26 }, { width: 10 }, { width: 12 }, ...TYPES.map(() => ({ width: 12 }))];
    ws.addRow(['계약외 업무 월간 내역서 (내부관리용)']).font = { bold: true, size: 15 };
    ws.addRow([`대상: ${month.replace('-', '년 ')}월 · ${siteLabel}`]);
    ws.addRow([`만든 날: ${new Date().toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })}`]).font = { color: { argb: 'FF808080' } };
    ws.addRow([]);
    headRow(ws.addRow(['사업장', '건수', '작업시간(h)', ...TYPES.map(t => `${t}(h)`)]));
    const bySite = new Map();
    rows.forEach(e => { const k = nameOf(e); const v = bySite.get(k) || { n: 0, m: 0, t: {} }; v.n++; v.m += e.minutes; if (e.category) v.t[e.category] = (v.t[e.category] || 0) + e.minutes; bySite.set(k, v); });
    for (const [k, v] of bySite) ws.addRow([k, v.n, H(v.m), ...TYPES.map(t => v.t[t] ? H(v.t[t]) : '')]).eachCell({ includeEmpty: true }, box);
    const tot = ws.addRow(['합계', rows.length, H(rows.reduce((a, e) => a + e.minutes, 0)), ...TYPES.map(t => { const m = rows.filter(e => e.category === t).reduce((a, e) => a + e.minutes, 0); return m ? H(m) : ''; })]);
    tot.eachCell({ includeEmpty: true }, c => { box(c); c.font = { bold: true }; c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F0EA' } }; });
    if (!rows.length) ws.addRow(['이 달에 기록된 계약외 업무가 없습니다.']);

    // 2. 상세 내역 (그림은 오른쪽 칸에 3개까지 나란히)
    const wd = wb.addWorksheet('상세 내역');
    const cols = [['번호', 7], ['작업일자', 12], ['사업장', 20], ['작업 유형', 11], ['시작', 7], ['종료', 7], ['작업시간(h)', 10], ['작업자', 18], ['요청자', 14], ['요청 방법', 10], ['요청일', 12], ['작업내용', 60], ['비고', 20], ['첨부파일', 24], ['작성자', 10], ['그림', 34]];
    wd.columns = cols.map(([, w]) => ({ width: w }));
    headRow(wd.addRow(cols.map(([h]) => h)));
    wd.views = [{ state: 'frozen', ySplit: 1 }];
    for (const e of rows) {
      const t = text(e.content);
      const r = wd.addRow([e.no, e.date, nameOf(e), TYPES.includes(e.category) ? e.category : '미분류', e.start, e.end, H(e.minutes), e.workers || '', e.requester || '', e.reqMethod || '', e.reqDate || '', t, e.note || '', (e.files || []).map(f => f.name).join('\n'), e.by.name, (e.images || []).length > 3 ? `그림 ${e.images.length}개 중 3개` : '']);
      r.eachCell({ includeEmpty: true }, c => { box(c); c.alignment = { vertical: 'top', wrapText: true }; });
      let hPt = Math.min(400, 15 * Math.max(t.split('\n').length, (e.files || []).length, 1) + 6), placed = 0;
      for (const f of (e.images || []).slice(0, 3)) {
        try {
          const ext = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/gif': 'gif' }[f.type];
          if (!ext) continue;
          const buf = fs.readFileSync(path.join(dirOf(e.id), f.id));
          const sz = fit(imgSize(buf), 230, 150);
          wd.addImage(wb.addImage({ buffer: buf, extension: ext }), { tl: { col: cols.length - 1 + placed + 0.05, row: r.number - 1 + 0.05 }, ext: { width: sz.w, height: sz.h }, editAs: 'oneCell' });
          hPt = Math.max(hPt, sz.h * 0.75 + 8);
          placed++;
        } catch { /* 읽을 수 없는 그림은 건너뜀 */ }
      }
      r.height = Math.min(409, hPt);
    }
    wd.getColumn(cols.length + 1).width = 34; wd.getColumn(cols.length + 2).width = 34;
    return { buf: await wb.xlsx.writeBuffer(), count: rows.length, siteLabel };
  }

  return {
    TYPES, METHODS, monthXlsx,
    sitesOf,
    list: () => entries,
    // 내려받기: 그 글에 등록된 그림 · 파일만
    file(eid, fid) {
      const x = entries.find(e => e.id === eid);
      const f = x && [...(x.images || []), ...(x.files || [])].find(y => y.id === fid);
      const fp = f && path.join(dirOf(eid), f.id);
      return f && fs.existsSync(fp) ? { ...f, path: fp } : null;
    },
    act(user, b, db, roster) {
      const find = () => entries.find(x => x.id === b.id) || fail('글을 찾을 수 없습니다. (삭제되었을 수 있음)', 404);
      const mine = x => x.by.empNo === user.empNo || user.role === 'admin';
      switch (b.action) {
        case 'add': {
          const x = { id: newId(), no: lastNo + 1, ...clean(b, db, roster), by: { empNo: user.empNo, name: user.name }, created: Date.now(), updated: null };
          try { applyFiles(x, b); } catch (e) { fs.rmSync(dirOf(x.id), { recursive: true, force: true }); throw e; }
          lastNo++; entries.push(x); save(); return { id: x.id };
        }
        case 'update': {
          const x = find();
          if (!mine(x)) fail('본인이 쓴 글만 고칠 수 있습니다.', 403);
          const v = clean(b, db, roster, x), tmp = { id: x.id, files: x.files, images: x.images };
          applyFiles(tmp, b);
          Object.assign(x, v, { content: tmp.content, images: tmp.images, files: tmp.files, updated: Date.now() }); save(); return { id: x.id };
        }
        case 'delete': {
          const x = find();
          if (!mine(x)) fail('본인이 쓴 글만 지울 수 있습니다.', 403);
          entries = entries.filter(y => y !== x); save();
          fs.rmSync(dirOf(x.id), { recursive: true, force: true });
          return {};
        }
        default: fail('알 수 없는 작업');
      }
    },
  };
}

module.exports = { createWorklog };
