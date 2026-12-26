const api = window.bellorn
const $ = (name) => document.getElementById(name)
const dialog = document.querySelector('dialog')
const text = (id, value) => ($(id).textContent = value)
const number = (n) => n.toLocaleString('en-US')
const mb = (n) => (n / 1048576).toFixed(n >= 104857600 ? 0 : 1) + ' MB'
let state,
  draft,
  busy = false,
  scanning = false,
  timer,
  action
function message(msg) {
  if (!msg) return
  if (dialog.open) {
    text('dialogMsg', msg)
    return
  }
  text('toast', msg)
  $('toast').hidden = false
  clearTimeout(timer)
  timer = setTimeout(() => ($('toast').hidden = true), 5500)
}
function error(e) {
  message(e.message.split('Error: ').pop())
}
function bind(el, fn) {
  el.onclick = () => Promise.resolve().then(fn).catch(error)
}
function check(id, ok, label) {
  text(id, label)
  $(id).classList.toggle('ok', !!ok)
}
function button(label, enabled, fn) {
  const play = $('play')
  play.querySelector('span').textContent = label
  play.classList.toggle('compact', label.length > 10)
  play.disabled = !enabled
  action = fn
}
function progress(phase, detail, percent, meta) {
  text('phase', phase)
  text('detail', detail)
  $('detail').title = detail
  $('meta').textContent = meta || 'Minecraft 1.21.1　·　NeoForge 21.1.251　·　Java 21'
  $('percent').textContent = percent === null ? '' : percent + '%'
  const bar = document.querySelector('progress')
  if (percent === null) bar.removeAttribute('value')
  else bar.value = percent
}
function render(s) {
  document.body.classList.toggle('windows', s.windows)
  text('pack', s.pack ? 'v' + s.pack : '버전 미확인')
  check('prism', s.exe, s.exe ? '설치됨' : '경로 확인')
  check('msa', s.msa, s.msa ? '로그인됨' : '로그인 필요')
  check(
    'files',
    !s.pending && !s.error,
    s.error ? '확인 실패' : s.pending ? '업데이트 필요' : 'v' + s.pack,
  )
  const notice = s.notice || {}
  text(
    'noticeLabel',
    notice.blockLaunch ? '서버 점검' : notice.level === 'warning' ? '중요 공지' : '서버 공지',
  )
  text(
    'headline',
    notice.title ||
      (notice.blockLaunch
        ? '점검이 끝난 후 다시 접속해 주세요.'
        : '벨로른 왕도에 오신 것을 환영합니다.'),
  )
  text(
    'body',
    notice.body ||
      (s.tailscale
        ? '접속 전에 Tailscale 연결을 확인하세요. 모험을 시작하는 방법은 게임 가이드에서 확인할 수 있습니다.'
        : '새로운 여정을 시작하기 전에 게임 가이드를 확인해 보세요.'),
  )
  const again = () => refresh()
  if (s.gate === 'maintenance') {
    progress('서버 점검 중', '점검 종료 후 다시 확인하세요.', 0)
    button('서버 점검 중', false)
  } else if (s.gate === 'upgrade') {
    progress('접속기 업데이트 필요', '새 버전을 내려받아 설치해 주세요.', 0)
    button('접속기 업데이트', true, () => api.open('release'))
  } else if (!s.exe) {
    progress('Prism Launcher 설치 필요', '설치 후 설정에서 자동 재탐지를 선택하세요.', 0)
    button('Prism Launcher 설치', true, async () => {
      await api.open('prism')
      settings()
    })
  } else if (!s.msa) {
    progress('Microsoft 로그인 필요', 'Prism에서 정품 계정을 추가하세요.', 0)
    button('Prism에서 로그인', true, () => run(true))
    $('play').title = 'Prism 열어 로그인하기'
  } else if (s.error) {
    progress('배포 확인 실패', s.error, 0)
    button('다시 확인', true, again)
  } else {
    $('play').title = ''
    if (s.pending)
      progress(
        '업데이트 준비',
        mb(s.bytes) + ' 다운로드' + (s.music ? '　·　음악 ' + mb(s.music) + ' 유지' : ''),
        0,
      )
    else
      progress(
        '최신 상태',
        (s.music ? '음악 ' + mb(s.music) + ' 포함 ' : '') + number(s.count) + '개 파일 검증됨',
        100,
      )
    button(s.pending ? '업데이트 및 접속' : '벨로른 접속', true, () => run(true))
  }
}
async function ping() {
  const result = await api.ping()
  if (!result) return
  const r = result
  text(
    'server',
    r.online
      ? '온라인　·　' + r.playersOnline + '/' + r.playersMax + '　·　' + r.latencyMs + ' ms'
      : '오프라인',
  )
  $('server').classList.toggle('online', r.online)
  $('server').title = r.online
    ? r.motd
    : state?.tailscale
      ? 'Tailscale 연결을 확인하세요.'
      : '서버 응답 없음'
}
async function refresh() {
  if (busy || scanning) return
  scanning = true
  $('reload').disabled = true
  button('확인 중', false)
  progress('파일 확인 중', '배포 정보와 설치 파일 비교', null)
  try {
    state = await api.inspect()
    render(state)
    ping().catch(error)
  } catch (e) {
    error(e)
    button('다시 확인', true, refresh)
  } finally {
    scanning = false
    $('reload').disabled = false
  }
}
api.progress((p) => {
  check('files', false, '업데이트 중')
  const pct = p.total ? Math.floor((100 * p.bytes) / p.total) : 0
  progress(
    '업데이트 다운로드 중',
    '(' + Math.min(p.done + 1, p.files) + '/' + p.files + ')　·　' + mb(p.speed) + '/s',
    pct,
    mb(p.bytes) + ' / ' + mb(p.total) + '　·　' + p.name,
  )
})
async function run(play) {
  if (scanning || busy) return
  busy = true
  $('settings').disabled = $('reload').disabled = true
  button('작업 취소', true, () => api.cancel())
  progress('파일 검증 중', 'SHA-512 무결성 검사', null)
  try {
    message(await (play ? api.play() : api.repair()))
  } finally {
    busy = false
    $('settings').disabled = $('reload').disabled = false
    await refresh()
  }
}
function compact(path) {
  const value = path.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~')
  return value.length > 53 ? value.slice(0, 16) + '…' + value.slice(-35) : value
}
function paths(exe, data) {
  $('exe').value = compact(exe) || '미탐지 · 직접 선택하세요'
  $('data').value = compact(data)
  $('exe').title = exe
  $('data').title = data
}
function settings() {
  if (!state || busy) return
  draft = { ...state.config }
  $('ram').value = draft.ram
  $('ram').oninput()
  $('auto').checked = draft.auto
  text('recommend', '권장 ' + number(state.ram || 6144) + ' MB')
  paths(draft.exe || state.exe, draft.data || state.data)
  $('url').value = draft.url
  $('url').readOnly = state.env
  $('repair').disabled = !state.exe || !!state.gate
  text('version', '접속기 v' + state.version + '　·　무서명 앱입니다. 공식 배포처를 확인하세요.')
  text('dialogMsg', '')
  document.querySelector('details').open = false
  dialog.showModal()
}
$('ram').oninput = () => text('amount', number(+$('ram').value) + ' MB')
bind($('settings'), settings)
bind($('reload'), refresh)
bind($('close'), () => dialog.close())
bind($('play'), () => action?.())
bind($('reset'), async () => {
  const p = await api.defaults()
  draft.exe = draft.data = ''
  paths(p.exe, p.data)
  $('repair').disabled = !p.exe || !!state.gate
  text(
    'dialogMsg',
    p.exe ? '자동으로 찾은 경로입니다. 저장하면 적용됩니다.' : '실행 파일을 직접 선택해 주세요.',
  )
})
for (const el of document.querySelectorAll('[data-link]')) bind(el, () => api.open(el.dataset.link))
for (const el of document.querySelectorAll('[data-pick]'))
  bind(el, async () => {
    const key = el.dataset.pick
    const file = await api.choose(key)
    if (file) {
      draft[key] = $(key).title = file
      $(key).value = compact(file)
      if (key === 'exe') $('repair').disabled = !!state.gate
    }
  })
async function save() {
  await api.save({ ...draft, ram: +$('ram').value, auto: $('auto').checked, url: $('url').value.trim() })
  dialog.close()
}
bind($('save'), async () => {
  await save()
  await refresh()
  message('설정을 저장했습니다.')
})
bind($('repair'), async () => {
  await save()
  await run(false)
})
bind($('folder'), () => api.folder())
bind($('copy'), async () => message(await api.copy()))
window.addEventListener('focus', () => {
  if (state && !dialog.open && !busy && (!state.msa || !state.exe)) refresh()
})
setInterval(() => ping().catch(error), 30000)
setInterval(() => {
  if (state?.gate === 'maintenance' && !dialog.open) refresh()
}, 60000)
refresh()
