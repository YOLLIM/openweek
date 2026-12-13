// 문의 및 제안 게시판: data/board.json 에 저장. 새 글이 올라오면 정해진 주소로 알림 메일을 보낸다.
// 댓글이 달리면 글쓴이와 정해진 주소로 알림 메일을 보낸다 (댓글 쓴 사람 본인에게는 보내지 않음).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 새 글 · 댓글 알림 메일 받는 사람 (고정, 전산개발담당자)
const NOTIFY_TO = 'upsan77@gmail.com';
const CATEGORIES = ['문의', '개선 제안'];
// 첨부파일: 글 하나에 5개, 파일 하나 10MB, 합계 12MB. 실행 파일은 받지 않는다.
const MAX_FILES = 5, MAX_FILE = 10 * 1024 * 1024, MAX_TOTAL = 12 * 1024 * 1024;
const BLOCKED = /\.(exe|bat|cmd|com|msi|scr|ps1|vbs|vbe|js|jse|wsf|wsh|hta|cpl|jar|lnk|reg|dll)$/i;
// 화면에 바로 보여주는 그림 (그 외는 내려받기)
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const OTHER_TYPES = { '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.zip': 'application/zip', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.doc': 'application/msword',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation', '.ppt': 'application/vnd.ms-powerpoint', '.hwp': 'application/x-hwp', '.csv': 'text/csv; charset=utf-8' };
const typeOf = name => { const ext = path.extname(name).toLowerCase(); return IMAGE_TYPES[ext] || OTHER_TYPES[ext] || 'application/octet-stream'; };
const STATUSES = ['접수', '처리 중', '완료'];
// 지운 글은 휴지통에 30일 보관 후 영구 삭제
const TRASH_DAYS = 30;
// 리액션(이모티콘): 이 목록에 있는 것만 받는다. [이모지, 검색어]
const REACTIONS = [
  ['기본', [['❤️', '하트 사랑 좋아요'], ['👍', '좋아요 최고 엄지'], ['✅', '확인 체크 완료'], ['😄', '웃음 기쁨'], ['😮', '놀람 와'], ['🥲', '감동 웃픔'],
    ['😍', '하트눈 반함'], ['😆', '신남 웃음'], ['🥺', '부탁 애원'], ['😂', '웃김 눈물 ㅋㅋ'], ['🥳', '축하 파티'], ['🤔', '생각 고민 글쎄']]],
  ['표정', [['😊', '미소 행복'], ['🙂', '미소'], ['😉', '윙크'], ['😎', '멋짐 선글라스'], ['🤩', '감탄 별눈'], ['😘', '뽀뽀'], ['😋', '맛있음 냠'],
    ['😅', '머쓱 식은땀'], ['😢', '슬픔 눈물'], ['😭', '엉엉 울음'], ['😓', '난감 땀'], ['😥', '아쉬움'], ['😤', '씩씩 의욕'], ['😡', '화남 분노'],
    ['😱', '충격 비명'], ['😴', '졸림 잠'], ['🤯', '머리 터짐 충격'], ['🥶', '추움'], ['🥵', '더움'], ['😇', '천사 착함'], ['😈', '악마 장난'],
    ['🙄', '어이없음'], ['😬', '어색 이런'], ['🤗', '포옹 안아줘'], ['🤭', '웃음 참기'], ['🫡', '경례 충성 알겠습니다'], ['👀', '눈 보는중 확인중']]],
  ['손', [['👌', '오케이 좋음'], ['👏', '박수 짝짝'], ['🙏', '감사 부탁 기도'], ['👋', '안녕 인사'], ['💪', '힘 화이팅'], ['🫶', '하트손 사랑'],
    ['👎', '싫어요 별로'], ['✌️', '브이 승리'], ['🤝', '악수 협력'], ['🙌', '만세 환호'], ['☝️', '하나 잠깐'], ['🤞', '행운 기원']]],
  ['하트', [['🧡', '주황 하트'], ['💛', '노랑 하트'], ['💚', '초록 하트'], ['💙', '파랑 하트'], ['💜', '보라 하트'], ['🖤', '검정 하트'], ['💔', '상처 하트 이별'], ['💯', '백점 완벽']]],
  ['기타', [['🎉', '축하 폭죽'], ['🔥', '불 대박 열정'], ['⭐', '별 중요'], ['✨', '반짝'], ['🚀', '로켓 빠름 출시'], ['💡', '아이디어 전구'],
    ['📌', '고정 중요 핀'], ['📝', '메모 기록'], ['⏰', '시간 알람 마감'], ['❓', '질문 물음표'], ['❗', '중요 느낌표'], ['⚠️', '주의 경고'],
    ['🐛', '버그 오류'], ['🛠️', '수리 작업 수정'], ['☕', '커피 휴식'], ['🍀', '행운']]],
];
const REACTION_SET = new Set(REACTIONS.flatMap(([, list]) => list.map(([e]) => e)));
const MAX_REACTION_KINDS = 20;

// nameOf(empNo): 사용 중인 계정의 이름 (없으면 빈 값) — 글쓴이 변경에 사용
function createBoard(dataDir, mailer, emailOf = () => '', nameOf = () => '') {
  const FILE = path.join(dataDir, 'board.json');
  let posts = [];
  try { posts = JSON.parse(fs.readFileSync(FILE, 'utf8')).posts || []; } catch { /* 처음 */ }
  const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify({ posts }, null, 1)); fs.renameSync(FILE + '.tmp', FILE); };
  const fail = (msg, status = 400) => { const e = new Error(msg); e.status = status; throw e; };
  const text = (v, max, label) => { const t = String(v ?? '').trim(); if (!t) fail(`${label}을(를) 입력하세요.`); return t.slice(0, max); };
  const find = id => posts.find(p => p.id === id && !p.deleted) || fail('글을 찾을 수 없습니다. (삭제되었을 수 있음)', 404);
  const findTrash = id => posts.find(p => p.id === id && p.deleted) || fail('휴지통에 없는 글입니다.', 404);
  const newId = () => crypto.randomBytes(6).toString('hex');
  const author = u => ({ empNo: u.empNo, name: u.name });
  const mine = (p, u) => p.by.empNo === u.empNo || u.role === 'admin';
  const FILE_DIR = path.join(dataDir, 'board');
  const fileDir = pid => path.join(FILE_DIR, pid);
  // 첨부 검사 후 저장: files = [{ name, data(base64) }] → [{ id, name, size, type }]
  // imagesOnly: 댓글 첨부는 그림 파일만
  function saveFiles(pid, files, imagesOnly) {
    if (!Array.isArray(files) || !files.length) return [];
    if (files.length > MAX_FILES) fail(`첨부파일은 ${MAX_FILES}개까지 올릴 수 있습니다.`);
    const list = files.map(f => {
      const name = path.basename(String(f.name || 'file')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'file';
      if (BLOCKED.test(name)) fail(`실행 파일은 첨부할 수 없습니다: ${name}`);
      if (imagesOnly && !IMAGE_TYPES[path.extname(name).toLowerCase()]) fail(`댓글에는 이미지(png · jpg · gif · webp · bmp)만 첨부할 수 있습니다: ${name}`);
      const buf = Buffer.from(String(f.data || ''), 'base64');
      if (!buf.length) fail(`빈 파일입니다: ${name}`);
      if (buf.length > MAX_FILE) fail(`파일 하나는 10MB까지 올릴 수 있습니다: ${name}`);
      return { name, buf };
    });
    if (list.reduce((a, x) => a + x.buf.length, 0) > MAX_TOTAL) fail('첨부파일은 합쳐서 12MB까지 올릴 수 있습니다.');
    fs.mkdirSync(fileDir(pid), { recursive: true });
    return list.map(({ name, buf }) => {
      const id = newId();
      fs.writeFileSync(path.join(fileDir(pid), id), buf);
      return { id, name, size: buf.length, type: typeOf(name) };
    });
  }
  // 내려받기: 글이나 그 글의 댓글에 등록된 파일만
  function file(pid, fid) {
    const p = posts.find(x => x.id === pid);
    const f = p && [...(p.files || []), ...p.comments.flatMap(c => c.files || [])].find(x => x.id === fid);
    const fp = f && path.join(fileDir(pid), f.id);
    return f && fs.existsSync(fp) ? { ...f, path: fp } : null;
  }

  // 댓글 알림: 글쓴이 + 전산개발담당자. 댓글 쓴 본인 · 같은 주소는 빼고, 메일이 늦어도 댓글 저장은 기다리지 않는다
  function notifyComment(p, c, u, baseUrl) {
    const self = String(emailOf(u.empNo) || '').toLowerCase();
    const to = [...new Set([emailOf(p.by.empNo), NOTIFY_TO].map(x => String(x || '').trim().toLowerCase()).filter(x => x && x !== self))];
    if (!to.length) return;
    const subject = `[주간업무보고 문의 및 제안] 새 댓글: ${p.title}`;
    const textBody = `문의 및 제안 게시판의 글에 새 댓글이 달렸습니다.\n\n번호: ${p.no}\n구분: ${p.category}\n제목: ${p.title}\n글쓴이: ${p.by.name}\n\n댓글 작성자: ${c.by.name}${c.admin ? ' (관리자)' : ''}\n작성 시각: ${new Date(c.at).toLocaleString('ko-KR')}\n\n${c.body || '(이미지)'}${c.files?.length ? `\n\n첨부 이미지 ${c.files.length}개: ${c.files.map(f => f.name).join(', ')}` : ''}\n\n게시판 보기: ${baseUrl}/#board`;
    const attachments = (c.files || []).map(f => ({ filename: f.name, path: path.join(fileDir(p.id), f.id), contentType: f.type }));
    for (const addr of to) {
      mailer.notify(addr, subject, textBody, attachments)
        .then(() => console.log(`[문의 및 제안 댓글] ${c.by.name} → ${p.title} · 알림 메일 보냄 (${addr})`))
        .catch(e => console.log(`[문의 및 제안 댓글] 알림 메일 실패 (${addr}) - ${e.message}`));
    }
  }

  // 목록: 최신 글부터
  const list = () => posts.filter(p => !p.deleted).sort((a, b) => b.at - a.at);
  // 휴지통: 지운 순서대로, 영구 삭제 예정일 포함
  const trash = () => posts.filter(p => p.deleted).sort((a, b) => b.deleted.at - a.deleted.at).map(p => ({ ...p, purgeAt: p.deleted.at + TRASH_DAYS * 86400000 }));
  // 보관 기간이 지난 글은 첨부파일과 함께 영구 삭제
  function purgeOld() {
    const limit = Date.now() - TRASH_DAYS * 86400000;
    const old = posts.filter(p => p.deleted && p.deleted.at < limit);
    if (!old.length) return;
    posts = posts.filter(p => !old.includes(p));
    save();
    old.forEach(p => fs.rmSync(fileDir(p.id), { recursive: true, force: true }));
    console.log(`[문의 및 제안] 휴지통 ${TRASH_DAYS}일 지난 글 ${old.length}개 영구 삭제`);
  }
  purgeOld();
  setInterval(purgeOld, 6 * 3600 * 1000).unref();

  async function act(u, body, baseUrl) {
    switch (body.action) {
      case 'add': {
        const p = {
          id: newId(), no: (posts.reduce((m, x) => Math.max(m, x.no || 0), 0) + 1),
          category: CATEGORIES.includes(body.category) ? body.category : CATEGORIES[0],
          title: text(body.title, 120, '제목'), body: text(body.body, 5000, '내용'),
          by: author(u), at: Date.now(), status: STATUSES[0], comments: [],
        };
        p.files = saveFiles(p.id, body.files);
        posts.push(p);
        save();
        // 알림 메일 (첨부파일 포함): 실패해도 글은 올라간 상태로 두고 안내만 돌려준다
        let mail = 'sent';
        try {
          const fileLines = p.files.length ? `\n\n첨부파일 ${p.files.length}개: ${p.files.map(f => f.name).join(', ')}` : '';
          await mailer.notify(NOTIFY_TO, `[주간업무보고 문의 및 제안] [${p.category}] ${p.title}`,
            `문의 및 제안 게시판에 새 글이 올라왔습니다.\n\n번호: ${p.no}\n구분: ${p.category}\n제목: ${p.title}\n작성자: ${p.by.name}\n작성 시각: ${new Date(p.at).toLocaleString('ko-KR')}\n\n${p.body}${fileLines}\n\n게시판 보기: ${baseUrl}/#board`,
            p.files.map(f => ({ filename: f.name, path: path.join(fileDir(p.id), f.id), contentType: f.type })));
        } catch (e) { mail = e.message; }
        console.log(`[문의 및 제안] ${p.by.name}: ${p.title} · 알림 메일 ${mail === 'sent' ? '보냄' : '실패 - ' + mail}`);
        return { post: p, mail };
      }
      case 'comment': {
        const p = find(body.id);
        // 이미지만 올리는 댓글도 받는다
        const hasImg = Array.isArray(body.files) && body.files.length > 0;
        const c = { id: newId(), body: hasImg && !String(body.body ?? '').trim() ? '' : text(body.body, 3000, '댓글'), by: author(u), admin: u.role === 'admin', at: Date.now() };
        c.files = saveFiles(p.id, body.files, true);
        p.comments.push(c);
        save();
        notifyComment(p, c, u, baseUrl);
        return { post: p };
      }
      // 리액션 누르기 · 다시 누르면 취소 (글: cid 없음, 댓글: cid)
      case 'react': {
        const p = find(body.id);
        const target = body.cid ? p.comments.find(x => x.id === body.cid) || fail('댓글을 찾을 수 없습니다.', 404) : p;
        const e = String(body.emoji || '');
        if (!REACTION_SET.has(e)) fail('쓸 수 없는 이모티콘입니다.');
        const rs = target.reactions || (target.reactions = {});
        const list = rs[e] || [];
        if (list.some(x => x.empNo === u.empNo)) rs[e] = list.filter(x => x.empNo !== u.empNo);
        else {
          if (!rs[e] && Object.keys(rs).length >= MAX_REACTION_KINDS) fail(`이모티콘은 ${MAX_REACTION_KINDS}종류까지 달 수 있습니다.`);
          rs[e] = [...list, { empNo: u.empNo, name: u.name }];
        }
        if (!rs[e].length) delete rs[e];
        save();
        return { post: p };
      }
      case 'uncomment': {
        const p = find(body.id), c = p.comments.find(x => x.id === body.cid) || fail('댓글을 찾을 수 없습니다.', 404);
        if (c.by.empNo !== u.empNo && u.role !== 'admin') fail('본인 댓글만 지울 수 있습니다.', 403);
        p.comments = p.comments.filter(x => x !== c);
        for (const f of c.files || []) fs.rmSync(path.join(fileDir(p.id), f.id), { force: true });
        save();
        return { post: p };
      }
      // 글쓴이 변경 (관리자): 대신 올려 준 글을 실제 요청한 사람으로. 댓글 알림 메일도 바뀐 글쓴이에게 간다
      case 'author': {
        if (u.role !== 'admin') fail('글쓴이는 관리자만 바꿀 수 있습니다.', 403);
        const p = find(body.id);
        const empNo = String(body.empNo || ''), name = nameOf(empNo);
        if (!name) fail('사용 중인 사용자를 고르세요.');
        if (p.by.empNo === empNo) return { post: p };
        (p.authorLog ||= []).push({ from: p.by, to: { empNo, name }, by: author(u), at: Date.now() });
        p.by = { empNo, name };
        save();
        return { post: p };
      }
      case 'status': {
        if (u.role !== 'admin') fail('처리 상태는 관리자만 바꿀 수 있습니다.', 403);
        const p = find(body.id);
        if (!STATUSES.includes(body.status)) fail('알 수 없는 상태');
        p.status = body.status;
        save();
        return { post: p };
      }
      case 'edit': {
        const p = find(body.id);
        if (p.by.empNo !== u.empNo) fail('본인 글만 고칠 수 있습니다.', 403);
        p.title = text(body.title, 120, '제목'); p.body = text(body.body, 5000, '내용');
        if (CATEGORIES.includes(body.category)) p.category = body.category;
        p.edited = Date.now();
        save();
        return { post: p };
      }
      case 'delete': {
        // 바로 지우지 않고 휴지통으로 (첨부파일 · 댓글 그대로 보관)
        const p = find(body.id);
        if (!mine(p, u)) fail('본인 글이나 관리자만 지울 수 있습니다.', 403);
        p.deleted = { by: author(u), at: Date.now() };
        save();
        console.log(`[문의 및 제안] ${u.name} 이(가) ${p.no}번 글을 휴지통으로 옮김: ${p.title}`);
        return { ok: true };
      }
      case 'restore': {
        if (u.role !== 'admin') fail('휴지통은 관리자만 사용할 수 있습니다.', 403);
        const p = findTrash(body.id);
        delete p.deleted;
        save();
        console.log(`[문의 및 제안] ${u.name} 이(가) ${p.no}번 글을 되살림: ${p.title}`);
        return { post: p };
      }
      case 'purge': {
        if (u.role !== 'admin') fail('휴지통은 관리자만 사용할 수 있습니다.', 403);
        const p = findTrash(body.id);
        posts = posts.filter(x => x !== p);
        save();
        fs.rmSync(fileDir(p.id), { recursive: true, force: true });   // 첨부파일도 함께
        console.log(`[문의 및 제안] ${u.name} 이(가) ${p.no}번 글을 영구 삭제: ${p.title}`);
        return { ok: true };
      }
      default: fail('알 수 없는 작업');
    }
  }
  return { list, trash, act, file, NOTIFY_TO, CATEGORIES, STATUSES, REACTIONS };
}

module.exports = { createBoard };
