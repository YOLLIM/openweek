// 계약외 업무일지: 계약에 없는 사업장 작업을 날짜 · 시간 · 내용으로 기록하는 게시판.
// 사용자 관리에서 [계약외 사업장 관리 권한]이 체크된 사용자만 볼 수 있고,
// 사업장은 사업장 관리(네트워크부문 · ITOA)에서 [계약외 사업장]으로 체크한 곳만 고를 수 있다.
// data/worklog.json = { lastNo, entries: [{ id, no, site, siteName, date, start, end, minutes, workers, workerIds, requester, content, note, images, files, by, created, updated }] }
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
    // 작업자: 그 사업장 담당자 중에서 고른 사람 + 직접 적은 이름
    const members = site ? site.members : [];
    const workerIds = [...new Set((Array.isArray(b.workerIds) ? b.workerIds : []).map(String))].filter(x => members.some(m => m.empNo === x) || prev?.workerIds?.includes(x)).slice(0, 30);
    const nameOf = x => members.find(m => m.empNo === x)?.name || roster.find(u => u.empNo === x)?.name || '';
    const extra = str(b.workersExtra, MAX_SHORT);
    const workers = [...workerIds.map(nameOf).filter(Boolean), ...(extra ? [extra] : [])].join(', ');
    return {
      site: b.site, siteName: site ? site.name : prev.siteName,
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

  return {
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
