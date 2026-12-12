// 계약외 업무일지: 계약에 없는 사업장 작업을 날짜 · 시간 · 내용으로 기록하는 게시판.
// 사용자 관리에서 [계약외 사업장 관리 권한]이 체크된 사용자만 볼 수 있고,
// 사업장은 사업장 관리(네트워크부문 · ITOA)에서 [계약외 사업장]으로 체크한 곳만 고를 수 있다.
// data/worklog.json = { entries: [{ id, no, site, siteName, date, start, end, minutes, workers, requester, content, note, by, created, updated }] }
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MAX_CONTENT = 4000, MAX_SHORT = 100;

function createWorklog(dataDir) {
  const FILE = path.join(dataDir, 'worklog.json');
  let entries = [], lastNo = 0;
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); entries = d.entries || []; lastNo = d.lastNo || 0; } catch { /* 처음 */ }
  lastNo = Math.max(lastNo, ...entries.map(e => e.no || 0));
  const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify({ lastNo, entries }, null, 1)); fs.renameSync(FILE + '.tmp', FILE); };
  const fail = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
  const str = (v, max) => String(v ?? '').trim().slice(0, max);
  const toMin = t => { const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t); return m ? +m[1] * 60 + +m[2] : null; };

  // 고를 수 있는 사업장: [{ key: 'net:<id>' | 'itoa:<id>', name, dept }]
  function sitesOf(db) {
    const out = [];
    const add = (dept, groups, sites, label) => {
      for (const g of groups || []) for (const s of (sites || []).filter(x => x.groupId === g.id && x.extra)) out.push({ key: `${dept}:${s.id}`, name: label(g, s), dept, active: s.active !== false });
    };
    add('net', db.groups, db.sites, (g, s) => (g.name === s.name ? s.name : `${g.name} ${s.name}`));
    add('itoa', db.itoa?.groups, db.itoa?.sites, (g, s) => (g.name === s.name ? s.name : `${g.name}_${s.name}`));
    return out;
  }

  // 입력 검사 → 저장할 값
  function clean(b, db, prev) {
    const sites = sitesOf(db);
    const site = sites.find(s => s.key === b.site);
    // 고칠 때는 이미 계약외에서 빠진 사업장이어도 그대로 둘 수 있게
    if (!site && !(prev && prev.site === b.site)) fail('사업장을 고르세요. (사업장 관리에서 계약외 사업장으로 체크된 곳만 고를 수 있습니다)');
    const date = str(b.date, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) fail('작업일자를 입력하세요.');
    const start = str(b.start, 5), end = str(b.end, 5);
    const s = toMin(start), e = toMin(end);
    if (s === null || e === null) fail('작업 시작 · 종료 시간을 입력하세요.');
    if (s === e) fail('시작 시간과 종료 시간이 같습니다.');
    const content = str(b.content, MAX_CONTENT);
    if (!content) fail('작업내용을 입력하세요.');
    return {
      site: b.site, siteName: site ? site.name : prev.siteName,
      date, start, end, minutes: e > s ? e - s : e + 1440 - s,   // 종료가 시작보다 이르면 다음 날 끝난 작업
      workers: str(b.workers, MAX_SHORT), requester: str(b.requester, MAX_SHORT), note: str(b.note, 1000), content,
    };
  }

  return {
    sitesOf,
    list: () => entries,
    act(user, b, db) {
      const find = () => entries.find(x => x.id === b.id) || fail('글을 찾을 수 없습니다. (삭제되었을 수 있음)', 404);
      const mine = x => x.by.empNo === user.empNo || user.role === 'admin';
      switch (b.action) {
        case 'add': {
          const x = { id: crypto.randomBytes(6).toString('hex'), no: ++lastNo, ...clean(b, db), by: { empNo: user.empNo, name: user.name }, created: Date.now(), updated: null };
          entries.push(x); save(); return { id: x.id };
        }
        case 'update': {
          const x = find();
          if (!mine(x)) fail('본인이 쓴 글만 고칠 수 있습니다.', 403);
          Object.assign(x, clean(b, db, x), { updated: Date.now() }); save(); return { id: x.id };
        }
        case 'delete': {
          const x = find();
          if (!mine(x)) fail('본인이 쓴 글만 지울 수 있습니다.', 403);
          entries = entries.filter(y => y !== x); save(); return {};
        }
        default: fail('알 수 없는 작업');
      }
    },
  };
}

module.exports = { createWorklog };
