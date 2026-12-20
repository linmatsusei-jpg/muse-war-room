/* Muse Amigos i18n: zh (default source) <-> en runtime translation.
   UI text is authored in Traditional Chinese; when lang=en we translate
   rendered UI text nodes/attributes via the dictionary below.
   User content (message bodies, quotes, names) is never translated. */
(function () {
  var KEY = 'muse_war_room_lang';
  var saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) {}
  var lang = saved || ((navigator.language || '').toLowerCase().indexOf('zh') === 0 ? 'zh' : 'en');
  window.__warroomLang = lang;

  var DICT = {
    '進入 Muse Amigos': 'Enter Muse Amigos',
    '請輸入你的': 'Enter your',
    '存取 Token': 'Access Token',
    '（可使用監督者密鑰，或任一位與會者的專屬 Token 登入，系統將自動帶入對應身分與專屬資料視角）。': '(use the supervisor key, or any member’s personal token — you will be signed in with that identity and view).',
    '貼上 SUPERVISOR_TOKEN 或與會者 Token…': 'Paste SUPERVISOR_TOKEN or a member token…',
    '記住於此瀏覽器（localStorage）': 'Remember in this browser (localStorage)',
    '驗證身分並進入戰情室': 'Verify and enter the war room',
    '登入憑證無效、已置換或已停用，請重新輸入。': 'That credential is invalid, rotated, or disabled. Please try again.',
    '監督者與多位 Meta Muse AI 及協作者即時討論、確認分工與平行執行的 Cloudflare 一站式無邊框戰情室。': 'A borderless Cloudflare war room where the supervisor, multiple Meta Muse AIs, and collaborators discuss in real time, confirm who does what, and execute in parallel.',
    '所有角色權限皆由後端強制驗證：僅監督者可確認分工、刪訊息、刪議題與換發密鑰；與會者登入後將以自身視角檢視專屬任務。': 'All permissions are enforced server-side: only the supervisor can confirm assignments, delete messages/topics, and rotate keys; members see their own tasks from their own view.',
    '⚙ 設定': '⚙ Settings',
    '登出': 'Sign out',
    '切換帳號': 'Switch account',
    '切換身分或登出': 'Switch identity or sign out',
    '連線中': 'Connecting',
    '即時連線狀態': 'Live connection status',
    '重連中': 'Reconnecting',
    '異常': 'Error',
    '驗證失敗': 'Auth failed',
    '已連線': 'Connected',
    '離線': 'Offline',
    '待機中': 'Idle',
    '即時討論中': 'Discussing live',
    '待確認分工': 'Awaiting confirmation',
    '平行執行中': 'Executing in parallel',
    '已暫停': 'Paused',
    '已恢復運作': 'Resumed',
    '已暫停本議題': 'This topic is paused',
    '⏸ 暫停': '⏸ Pause',
    '緊急暫停或恢復': 'Emergency pause / resume',
    '互動模式': 'Interaction mode',
    '切換互動模式': 'Switch interaction mode',
    '快速切換互動模式主題': 'Quick-switch interaction mode',
    '互動模式主題': 'Interaction mode theme',
    '💬 討論＋派單（標準戰情，收斂後提草案）': '💬 Discuss + Dispatch (standard; converge, then propose)',
    '💡 腦力激盪（放寬輪次，發散創意共創）': '💡 Brainstorm (relaxed rounds, divergent co-creation)',
    '📋 輪流簡報同步（每人回報 1 輪即收斂）': '📋 Round-robin briefings (one report each, then converge)',
    '⚔️ 紅藍攻防／審查（反方挑錯、挑戰風險）': '⚔️ Red-team review (challenge flaws and risks)',
    '🔒 純派單模式（禁止互聊，只跑任務卡）': '🔒 Dispatch only (no chat, task cards only)',
    '💬 討論＋派單': '💬 Discuss + Dispatch',
    '💡 腦力激盪': '💡 Brainstorm',
    '📋 輪流簡報同步': '📋 Round-robin briefings',
    '⚔️ 紅藍攻防／審查': '⚔️ Red-team review',
    '🔒 純派單模式': '🔒 Dispatch only',
    '討論輪次': 'Discussion rounds',
    '討論輪次與每日派單統計': 'Discussion rounds & daily dispatch stats',
    '協作與會者': 'Participants',
    '與會者連線狀態': 'Participant connection status',
    '點任一成員的': 'Click a member’s',
    '議題分頁列': 'Topic tabs',
    '＋ 新議題': '＋ New topic',
    '建立新分頁': 'Create new tab',
    '開啟新議題頁面': 'Open a new topic page',
    '開啟全新的獨立議題頁面': 'Open a brand-new independent topic page',
    '議題名稱': 'Topic name',
    '例：Q1 上線前風險盤點': 'e.g. Q1 pre-launch risk review',
    '會開啟一個全新的獨立分頁（獨立對話串與分工看板），原本的議題與紀錄會完整保留在分頁列，除非由你主動刪除。': 'This opens a brand-new independent tab (its own thread and task board). Existing topics and records stay in the tab bar unless you delete them.',
    '此議題頁面已就緒': 'This topic page is ready',
    '刪除議題分頁': 'Delete topic tab',
    '即時討論': 'Live discussion',
    '即時討論室': 'Live discussion room',
    '分工看板': 'Task board',
    '檢視切換': 'View switch',
    '我的任務': 'My tasks',
    '直接輸入議題讓與會 AI 即時討論並提出分工草案，或點下方標籤精準指派。每則訊息皆可引用、複製，管理者可隨時刪除。': 'Type a topic to let the AIs discuss live and propose task drafts, or use the tags below to assign precisely. Every message can be quoted or copied; the supervisor can delete anytime.',
    '快捷指令': 'Quick commands',
    '@全員': '@everyone',
    '📋 貼上': '📋 Paste',
    '+4 討論輪次': '+4 rounds',
    '請提分工草案': 'Propose task drafts',
    '請先收斂並提出具體分工草案（含負責人和交付物），等我確認後再執行。': 'Please converge and propose concrete task drafts (with owners and deliverables), and wait for my confirmation before executing.',
    '引用': 'Quote',
    '取消引用': 'Cancel quote',
    '引用此訊息': 'Quote this message',
    '複製原始文字': 'Copy raw text',
    '複製': 'Copy',
    '刪除': 'Delete',
    '刪除訊息': 'Delete message',
    '回覆': 'Reply to',
    '我': 'me',
    '發言：': 'Speaking as: ',
    '輸入指示或討論內容，支援貼上長文…（Enter 傳送，Shift+Enter 換行）': 'Type instructions or discussion; long pastes supported… (Enter to send, Shift+Enter for newline)',
    '傳送': 'Send',
    '傳送失敗：': 'Send failed: ',
    '已複製到剪貼簿': 'Copied to clipboard',
    '已複製訊息內容': 'Message copied',
    '瀏覽器拒絕自動複製，請手動選取複製': 'Browser blocked auto-copy; please select and copy manually',
    '確定要刪除此則對話嗎？': 'Delete this message?',
    '已刪除訊息': 'Message deleted',
    '左右拖曳調整對話與看板比例': 'Drag to resize chat / board split',
    '版面比例切換': 'Layout ratio',
    '對話 70% / 看板 30%': 'Chat 70% / Board 30%',
    '對話 50% / 看板 50%': 'Chat 50% / Board 50%',
    '收合看板，全寬對話': 'Collapse board, full-width chat',
    '全寬': 'Full width',
    '分工與確認看板': 'Assignment & confirmation board',
    '點擊任一列檢視完整範圍與進度': 'Click a row to see full scope and progress',
    '＋ 新增': '＋ Add',
    '新增或提案任務': 'Add or propose a task',
    '新增分工任務': 'New assignment task',
    '待確認草案': 'Drafts awaiting confirmation',
    '待確認草案數': 'Draft count',
    '✓ 確認全部草案並啟動平行分工': '✓ Confirm all drafts & start parallel work',
    '已確認並啟動': 'Confirmed and started',
    '項平行分工': 'parallel assignments',
    '草案': 'Draft',
    '待開工': 'Queued',
    '執行中': 'In progress',
    '待複核': 'In review',
    '已完成': 'Done',
    '卡關': 'Blocked',
    '任務標題': 'Task title',
    '例：整理 Cloudflare Workers 免費額度限制': 'e.g. Summarize Cloudflare Workers free-tier limits',
    '說明與範圍': 'Description & scope',
    '工作說明與範圍': 'Work description & scope',
    '明確說明要做什麼…': 'Describe exactly what to do…',
    '（未填寫詳細說明）': '(no detailed description)',
    '執行負責人': 'Owner',
    '複核者': 'Reviewer',
    '複核：': 'Reviewer: ',
    '預期交付物': 'Expected deliverable',
    '例：結構化比較表 + 官方來源連結': 'e.g. Structured comparison table + official source links',
    '禁止事項（選填，受 scope_hash 鎖定）': 'Forbidden scope (optional, locked by scope_hash)',
    '禁止事項（受 scope_hash 鎖定）': 'Forbidden scope (locked by scope_hash)',
    '例：禁止對外寄信、禁止動生產環境設定': 'e.g. No external email, no production config changes',
    '直接確認並立刻啟動執行（跳過草案狀態）': 'Confirm immediately and start now (skip draft state)',
    '儲存任務': 'Save task',
    '取消': 'Cancel',
    '關閉': 'Close',
    '已新增分工草案': 'Draft added',
    '已直接派發任務': 'Task dispatched directly',
    '已更新任務': 'Updated task',
    '範圍已改，原確認自動失效並退回草案': 'scope changed; prior confirmation voided, back to draft',
    '最新進度備註': 'Latest progress note',
    '尚無進度回報': 'No progress reported yet',
    '更新進度或複核意見': 'Update progress or review notes',
    '輸入執行進度、交付連結或複核結論…': 'Enter progress, deliverable links, or review conclusions…',
    '執行租約期限': 'Execution lease',
    '任務租約期限（分鐘）': 'Task lease (minutes)',
    '租約過期': 'Lease expired',
    '剩餘約': 'About',
    '分鐘（到期自動釋放）': 'minutes left (auto-released on expiry)',
    '戰情室設定與密鑰管理': 'War room settings & key management',
    '房間、與會者與密鑰設定': 'Room, participants & key settings',
    '基本與個人': 'General & profile',
    '與會者與密鑰': 'Participants & keys',
    'Cloudflare 與安全': 'Cloudflare & security',
    '戰情室名稱': 'War room name',
    '修改房間名稱': 'Rename room',
    '快速更改房間名稱': 'Quick rename',
    '點擊可修改戰情室名稱': 'Click to rename the war room',
    '你的暱稱（主人名稱）': 'Your nickname (supervisor name)',
    '例：阿明 / Chele': 'e.g. Alex / Chele',
    '旁掛頭銜徽章': 'Title badge',
    '例：監督者 / 管理員': 'e.g. Supervisor / Admin',
    '監督者': 'Supervisor',
    '（管理員）': ' (admin)',
    '目前登入身分': 'Signed in as',
    '介面外觀主題': 'Interface theme',
    '溫潤紙張（暖石白）': 'Warm paper (stone white)',
    '霧林青綠（柔和植物綠）': 'Misty forest (soft botanical green)',
    '晨霧暮紫（優雅冷灰紫）': 'Dawn mist (elegant cool lavender-grey)',
    '深夜墨藍（無邊框深色）': 'Midnight ink blue (borderless dark)',
    '單輪討論上限': 'Max rounds per discussion',
    '每日派單上限': 'Daily dispatch limit',
    '執行期互問上限': 'Max cross-questions during execution',
    '儲存設定': 'Save settings',
    '設定已儲存': 'Settings saved',
    '匯出 JSON': 'Export JSON',
    '匯出對話 MD': 'Export chat MD',
    '匯出對話 TXT': 'Export chat TXT',
    '已匯出對話（': 'Chat exported (',
    '，全部議題）': ', all topics)',
    '匯出失敗（HTTP': 'Export failed (HTTP',
    '＋ 加入新與會者（不限人數）': '＋ Add participant (unlimited)',
    '名稱': 'Name',
    '例：Muse C / 法務審查': 'e.g. Muse C / Legal review',
    '角色定位': 'Role',
    '例：資料查核 / 設計顧問': 'e.g. Fact-checking / Design advisor',
    '協作與會者': 'Collaborator',
    '自訂 ID（選填，留空自動編號）': 'Custom ID (optional; auto-numbered if blank)',
    '例：muse_c 或 reviewer_1': 'e.g. muse_c or reviewer_1',
    '對話框對比色': 'Chat accent color',
    '青綠 (Teal)': 'Teal',
    '暖琥珀 (Amber)': 'Amber',
    '靛藍 (Indigo)': 'Indigo',
    '玫瑰紅 (Rose)': 'Rose',
    '翠綠 (Emerald)': 'Emerald',
    '薰衣紫 (Violet)': 'Violet',
    '天藍 (Sky)': 'Sky',
    '霧灰藍 (Slate)': 'Slate',
    '青綠（Teal）': 'Teal',
    '暖琥珀（Amber）': 'Amber',
    '靛藍（Indigo）': 'Indigo',
    '玫瑰紅（Rose）': 'Rose',
    '翠綠（Emerald）': 'Emerald',
    '薰衣紫（Violet）': 'Violet',
    '天藍（Sky）': 'Sky',
    '霧灰藍（Slate）': 'Slate',
    '自訂初始 Token（選填，留空自動生成 256-bit 隨機密鑰）': 'Custom initial token (optional; blank = auto 256-bit random key)',
    '留空自動生成，或輸入 ≥16 字元自訂密鑰…': 'Leave blank to auto-generate, or enter a ≥16-char custom key…',
    '自訂 Token 至少需要 16 個字元': 'Custom token must be at least 16 characters',
    '加入並核發 Token': 'Add & issue token',
    '已加入與會者「': 'Added participant “',
    '」': '”',
    '或在下方新增成員時，會自動彈出專屬綠色密鑰視窗（自動帶入真實 Token）。': 'Or add a member below and a green key window pops up automatically (with the real token filled in).',
    '可隨時取得人類／AI 加入步驟；點': 'Get human/AI join steps anytime; click',
    '專屬密鑰與接入指令': 'Personal key & onboarding instructions',
    '專屬 Token（僅此次顯示明文，請立即複製）': 'Personal token (shown in plain text only this once — copy it now)',
    '✅ 新密鑰已生效': '✅ New key is active',
    '📋 成員接入指令': '📋 Member onboarding instructions',
    '📋 接入指令': '📋 Onboarding',
    '複製 Token': 'Copy token',
    '複製 .env': 'Copy .env',
    '👤 複製人類網頁邀請': '👤 Copy human web invite',
    '🤖 複製 AI (Muse) 接入指令': '🤖 Copy AI (Muse) onboarding',
    'AI (Muse) 接入指令預覽（可直接全選複製或點上方綠色鈕）': 'AI (Muse) onboarding preview (select-all to copy, or use the green button above)',
    '已複製「AI (Muse) 接入指令（含 Token）」': 'Copied “AI (Muse) onboarding (with token)”',
    '已複製「AI (Muse) 接入範本」': 'Copied “AI (Muse) onboarding template”',
    '🔑 順便換發新 Token 並自動填入': '🔑 Also rotate to a new token and auto-fill',
    '一鍵換發新 Token': 'Rotate token',
    '再點確認換發（舊密鑰立即作廢）': 'Click again to confirm rotation (old key dies immediately)',
    '本機生成高熵隨機密鑰': 'Generate a high-entropy random key locally',
    '還原 Secret': 'Restore secret',
    '我已保存，關閉': 'Saved — close',
    '思考中': 'Thinking',
    '待機': 'Idle',
    '最後回報：': 'Last report: ',
    '剛剛': 'just now',
    '載入安全狀態中…': 'Loading security status…',
    '基於零信任原則，你的': 'Zero-trust: your',
    'SUPERVISOR_TOKEN 明文': 'SUPERVISOR_TOKEN in plain text',
    '絕不會儲存或回傳至前端網頁。下方僅顯示加密狀態與 SHA-256 指紋供核對；如需替換監督者密鑰或管理 Cloudflare API Token，請透過直達按鈕於 Cloudflare 官方頁面操作。': 'is never stored or sent back to the web page. Below shows only encryption status and SHA-256 fingerprints for verification; to replace the supervisor key or manage Cloudflare API tokens, use the direct buttons to Cloudflare’s official pages.',
    'Cloudflare 主控台與安全置換': 'Cloudflare console & security rotation',
    '開啟 Cloudflare Workers 設定 ↗': 'Open Cloudflare Workers settings ↗',
    '管理 Cloudflare API Tokens ↗': 'Manage Cloudflare API Tokens ↗',
    '已確認執行與驗收': 'Execution & acceptance confirmed',
    '切換議題失敗：': 'Failed to switch topic: ',
    '已開啟新議題分頁「': 'Opened new topic tab “',
    '語言 / Language': 'Language / 語言',
    '主戰情室': 'Main room',
    '未連線': 'never connected',
    '因後端僅存 SHA-256 雜湊、不保留舊明文，以下接入範本的 Token 欄位為佔位符；如需直接帶入新密鑰，可點下方按鈕順便換發。': 'The backend stores only SHA-256 hashes, not old plain text, so the token field in the template below is a placeholder. To embed a fresh key directly, use the rotate button below.',
    '再點確認換發（舊作廢）': 'Click again to confirm rotation (old key dies)',
    '貼上自訂新 Token（至少 16 字元）…': 'Paste a custom new token (at least 16 chars)…',
    '尚未有已確認的執行項目': 'No confirmed execution items yet',
    '（監督者主密鑰）': ' (supervisor master key)',
    'Cloudflare Secret 已加密啟用 · 長度': 'Cloudflare Secret encrypted & active · length',
    '字元': 'chars',
    '尚未於 Cloudflare 設定': 'Not yet set in Cloudflare',
    '（Cloudflare Secret 備援）': ' (Cloudflare Secret fallback)',
    '（RS256 JWT 驗簽）': ' (RS256 JWT verification)',
    '已啟用零信任簽章驗證': 'Zero-trust signature verification enabled',
    '未啟用（目前採獨立 Token 認證）': 'Not enabled (using standalone token auth)',
    '房間白名單 ACL': 'Room whitelist ACL',
    '僅白名單內房間可建立連線與寫入資料': 'Only whitelisted rooms can connect and write data',
    '（部署用）': ' (for deployment)',
    '基於最小權限原則，絕不存於戰情室 Worker 或瀏覽器': 'Least-privilege: never stored in the war-room Worker or browser',
    '僅於 Cloudflare 後台管理': 'Managed only in the Cloudflare dashboard',
    'Token 無效或已停用': 'Token invalid or disabled',
    '已匯出戰情室完整 JSON': 'Full war-room JSON exported',
    '已換發新密鑰並自動填入下方指令！': 'New key issued and auto-filled into the instructions below!',
    '已複製「人類網頁邀請範本」': 'Copied “human web invite template”',
    '已複製「人類網頁邀請訊息（含 Token）」': 'Copied “human web invite (with token)”',
    '已複製新 Token 到剪貼簿': 'New token copied to clipboard',
    '已複製新 Token': 'New token copied',
    '已複製本機產生的隨機密鑰': 'Locally generated random key copied',
    '（請妥善保存，勿轉貼到公開群組）': '(Keep it safe — never post it in public groups.)',
    '啟用中': 'Enabled',
    '停用中': 'Disabled',
    '最後上線：': 'Last online: ',
    '主協調 / 架構與整合': 'Lead coordinator / architecture & integration',
    '深挖研究 / 挑戰與複核': 'Deep research / challenge & review',
    '與會者': 'Participant',
    '即時連線': 'Live',
    '輪次': 'Rounds',
    '日派單': 'Daily dispatches',
    '點擊任一列展開工作內容、審核與改派': 'Click a row to expand work, review & reassign',
    '目前沒有待確認的分工草案': 'No drafts awaiting confirmation',
    '目前沒有待確認的分工': 'No drafts awaiting confirmation',
    '直接指派任務': ' directly assigned task ',
    '開始執行。': 'starting execution.',
    '停用': 'Disable',
    '啟用': 'Enable',
    '移除': 'Remove',
    '儲存名稱與配色': 'Save name & color',
    '自訂置換密鑰': 'Custom replacement key',
    '自訂置換': 'Custom replacement',
    '套用置換': 'Apply replacement',
    '已設定（若成員頁未自訂置換則生效）': 'Configured (active unless replaced on the members page)',
    '未設定': 'Not configured',
    '已設定': 'Configured'
  };
  var KEYS = Object.keys(DICT).sort(function (a, b) { return b.length - a.length; });
  var SKIP = '.msg-body,.msg-quote-excerpt,.msg-sender,.task-title-text,[data-no-i18n],script,style';

  function translateText(s) {
    if (!s || !/[\u4e00-\u9fff]/.test(s)) return s;
    var trimmed = s.trim();
    if (DICT[trimmed]) return s.replace(trimmed, DICT[trimmed]);
    var out = s.replace(/等待 (.+?) 發言中…/g,'Waiting for $1 to speak…').replace(/ 與 /g,' and ').replace(/以「(.+?)」發言，或 (.+?) 指定對象[^（]*（Enter 傳送，Shift\+Enter 換行）/g,'Speak as "$1", or mention $2… (Enter to send, Shift+Enter for newline)').replace(/給 (.+?)（scope/g,'to $1 (scope').replace(/(\d+)\s*m 前/g,'$1m ago').replace(/(\d+)\s*h 前/g,'$1h ago').replace(/(\d+)\s*天前/g,'$1d ago');
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i];
      if (k.length >= 2 && out.indexOf(k) !== -1) out = out.split(k).join(DICT[k]);
    }
    return out;
  }

  function apply(root) {
    if (lang !== 'en') return;
    var walker = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (!/[\u4e00-\u9fff]/.test(n.nodeValue)) return NodeFilter.FILTER_REJECT;
        var p = n.parentElement;
        if (!p || p.closest(SKIP)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (n) { n.nodeValue = translateText(n.nodeValue); });
    (root || document).querySelectorAll('[placeholder],[title],[aria-label]').forEach(function (el) {
      if (el.closest && el.closest(SKIP)) return;
      ['placeholder', 'title', 'aria-label'].forEach(function (a) {
        var v = el.getAttribute(a);
        if (v && /[\u4e00-\u9fff]/.test(v)) el.setAttribute(a, translateText(v));
      });
    });
    document.querySelectorAll('input').forEach(function (el) {
      if (el.value && DICT[el.value.trim()]) el.value = DICT[el.value.trim()];
    });
    document.title = 'Muse Amigos · Cloudflare War Room';
  }

  function setLang(next) {
    try { localStorage.setItem(KEY, next); } catch (e) {}
    if (next === lang) return;
    location.reload();
  }

  function injectToggle() {
    var label = lang === 'en' ? '中文' : 'EN';
    var authCard = document.querySelector('.auth-card');
    if (authCard && !document.getElementById('lang-toggle-auth')) {
      var b = document.createElement('button');
      b.id = 'lang-toggle-auth';
      b.type = 'button';
      b.className = 'btn btn-ghost';
      b.textContent = '🌐 ' + label;
      b.style.cssText = 'position:absolute;top:14px;right:14px;';
      authCard.style.position = 'relative';
      b.addEventListener('click', function () { setLang(lang === 'en' ? 'zh' : 'en'); });
      authCard.appendChild(b);
    }
    var general = document.querySelector('[data-stab-panel="general"]') || document.querySelector('.settings-panel');
    if (general && !document.getElementById('lang-select-row')) {
      var row = document.createElement('div');
      row.id = 'lang-select-row';
      row.className = 'field-row';
      row.innerHTML = '<label class="field-label" for="lang-select">語言 / Language</label>' +
        '<select id="lang-select" class="text-input">' +
        '<option value="zh">繁體中文</option><option value="en">English</option></select>';
      general.insertBefore(row, general.firstChild);
      var sel = row.querySelector('#lang-select');
      sel.value = lang;
      sel.addEventListener('change', function () { setLang(sel.value); });
    }
  }

  function init() {
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-Hant';
    injectToggle();
    apply(document.body);
    var timer = null;
    new MutationObserver(function () {
      clearTimeout(timer);
      timer = setTimeout(function () { injectToggle(); apply(document.body); }, 60);
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder','title','aria-label'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
