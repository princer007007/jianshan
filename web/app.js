/* 见山 · app.js
 *
 * 分六块，从上到下：
 *   1. 元素与状态
 *   2. 说话（语音解锁 + 播报）
 *   3. 分拍引擎 —— 产品的心脏
 *   4. 摄像头（含没权限时的兜底）
 *   5. 看懂画面 —— 问模型，失败就退回本地
 *   6. 拍照、影调、原片
 *
 * 读的时候记住：见山唯一必须做到极致的是"把话说好"，
 * 所以第 3、5 块最重要，其余都是为它们服务的。
 */

'use strict';

/* ========== 1. 元素与状态 ========== */

var $ = function (id) { return document.getElementById(id); };

var el = {
  gate: $('gate'), gateNote: $('gate-note'), btnStart: $('btn-start'),
  camera: $('camera'), video: $('video'), still: $('still'), canvas: $('canvas'),
  btnTopic: $('btn-topic'), topicName: $('topic-name'), btnWhy: $('btn-why'),
  beatType: $('beat-type'), caption: $('caption'),
  btnAgain: $('btn-again'), btnShutter: $('btn-shutter'), btnMute: $('btn-mute'),
  result: $('result'), shot: $('shot'), toneBadge: $('tone-badge'),
  toneReason: $('tone-reason'), btnOrigin: $('btn-origin'), btnKeep: $('btn-keep'),
  picker: $('picker'), pickerList: $('picker-list'), btnPickerClose: $('btn-picker-close'),
  deep: $('deep'), deepTitle: $('deep-title'), deepBody: $('deep-body'), btnDeepClose: $('btn-deep-close'),
  fileInput: $('file-input')
};

var S = {
  card: null,          // 当前在播的那一份（模型给的，或本地的）
  beatIndex: 0,
  timer: null,
  muted: false,
  voice: null,
  stream: null,
  hasCamera: false,
  showingOrigin: false,
  lastShot: null,      // { dataURL, filter }
  asking: false,       // 正在问模型，防止重复请求
  waitTimer: null      // 等待期间那句过渡话的定时器
};

/* 问模型的接口地址。
 *
 * 两个平台的路径不一样，这里自动判断：
 *   Vercel        → /api/see
 *   CloudBase     → /see（HTTP 访问服务的触发路径）
 *
 * 本地开发时两个都不存在，会自动退回本地兜底。
 * 想手动指定就在 index.html 里设 window.JIANSHAN_API。 */
var SEE_API = (function () {
  if (window.JIANSHAN_API) return window.JIANSHAN_API;
  // CloudBase 静态托管的域名里带 tcloudbaseapp 或 tcb
  var h = location.hostname;
  if (h.indexOf('tcloudbaseapp') >= 0 || h.indexOf('tcb') >= 0) return '/see';
  return '/api/see';
})();

/* ========== 2. 说话 ========== */

/* iOS Safari 上 speechSynthesis 不在用户手势里碰过一次，之后就永远静默，
 * 而且不报错。所以"开始"按钮里必须先 speak 一次空内容把它叫醒。 */
function unlockSpeech() {
  if (!('speechSynthesis' in window)) return;
  try {
    var u = new SpeechSynthesisUtterance('');
    u.volume = 0;
    window.speechSynthesis.speak(u);
  } catch (e) { /* 不出声也不影响字幕 */ }
}

/* iOS 第一次拿语音列表可能是空数组，要等 voiceschanged */
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  var list = window.speechSynthesis.getVoices() || [];
  for (var i = 0; i < list.length; i++) {
    if ((list[i].lang || '').toLowerCase().indexOf('zh') === 0) {
      S.voice = list[i];
      return;
    }
  }
}
if ('speechSynthesis' in window) {
  pickVoice();
  window.speechSynthesis.onvoiceschanged = pickVoice;
}

function say(text) {
  if (S.muted || !text || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    var u = new SpeechSynthesisUtterance(text);
    if (S.voice) u.voice = S.voice;
    u.lang = 'zh-CN';
    u.rate = 0.98;
    u.pitch = 1.04;
    window.speechSynthesis.speak(u);
  } catch (e) { /* 字幕还在 */ }
}

function hushSpeech() {
  if ('speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch (e) {}
  }
}

/* ========== 3. 分拍引擎 ========== */

/* 一拍 = 一句短话 + 一段留给用户动的停顿。
 * 规矩（《指引语法》）：
 *   一拍只给一个动作或一个看法，不叠加
 *   拍与拍之间留真实停顿，不抢话
 *   用户没动也不催，最多说完这一轮就安静
 *   分几拍看场景定，不凑数 */

function showBeat(beat) {
  el.caption.classList.remove('on');
  el.beatType.classList.remove('on');
  setTimeout(function () {
    el.caption.textContent = beat.text || beat.占位 || '';
    el.beatType.textContent = beat.type || '';
    el.caption.classList.add('on');
    el.beatType.classList.add('on');
    say(beat.text);
  }, 180);
}

function playBeats(card) {
  stopBeats();
  S.card = card;
  S.beatIndex = 0;
  el.topicName.textContent = card.题材 || '看看';
  el.btnWhy.classList.toggle('hidden', !card.深层);
  el.btnShutter.classList.remove('ready');
  step();
}

function step() {
  var beats = S.card && S.card.beats;
  if (!beats || S.beatIndex >= beats.length) {
    // 说完就安静。不重复，不催促。
    el.beatType.classList.remove('on');
    el.btnShutter.classList.add('ready');
    return;
  }
  var beat = beats[S.beatIndex];
  showBeat(beat);
  S.beatIndex++;

  if (beat.wait > 0) {
    S.timer = setTimeout(step, beat.wait + 900);
  } else {
    el.btnShutter.classList.add('ready');
    setTimeout(function () { el.beatType.classList.remove('on'); }, 1600);
  }
}

function stopBeats() {
  if (S.timer) { clearTimeout(S.timer); S.timer = null; }
  hushSpeech();
}



/* 等的时候说一句，别让用户对着空屏幕。
 * 模型要 6-8 秒，一句话撑不住，所以分两段说。 */
function showWaiting() {
  el.caption.classList.remove('on');
  el.beatType.classList.remove('on');
  setTimeout(function () {
    el.beatType.textContent = '';
    el.caption.textContent = '我先看看……';
    el.caption.classList.add('on');
  }, 160);

  // 3 秒后还没回来，再补一句，让用户知道它还在想
  S.waitTimer = setTimeout(function () {
    if (!S.asking) return;
    el.caption.classList.remove('on');
    setTimeout(function () {
      if (!S.asking) return;
      el.caption.textContent = '嗯……';
      el.caption.classList.add('on');
    }, 200);
  }, 3200);
}

function clearWaiting() {
  if (S.waitTimer) { clearTimeout(S.waitTimer); S.waitTimer = null; }
}

/* ========== 4. 摄像头 ========== */

/* 两个已知的坑都在这里处理掉：
 *   一、navigator.mediaDevices 只在 HTTPS / localhost 下存在。
 *      用 http + 内网 IP 打开时它是 undefined，不是报错——必须自己判断。
 *   二、拿不到摄像头不能卡死。退路是"从相册选一张"，照样能听完整段引导。 */

function secureOK() {
  return !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}

function startCamera() {
  if (!secureOK()) return Promise.reject(new Error('INSECURE'));
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 } },
    audio: false
  }).then(function (stream) {
    S.stream = stream;
    S.hasCamera = true;
    el.video.srcObject = stream;
    return el.video.play().catch(function () {});
  });
}

/* 切后台、锁屏之后视频轨会被挂起，回前台要自己重新 play */
document.addEventListener('visibilitychange', function () {
  if (document.hidden) {
    stopBeats();
  } else if (S.hasCamera && el.video.srcObject) {
    el.video.play().catch(function () {});
  }
});

function useLocalFile(file) {
  var reader = new FileReader();
  reader.onload = function (e) {
    el.still.src = e.target.result;
    el.still.classList.add('on');
    el.video.style.display = 'none';
  };
  reader.readAsDataURL(file);
}

/* ========== 5. 看懂画面 ========== */

/* 抓一帧，缩小。
 * 为什么要缩：送给模型的图越小越快，512px 足够它看清东西了。
 * 这是省时间也是省钱。 */
function grabFrame(maxSide) {
  maxSide = maxSide || 512;
  var src, w, h;

  if (S.hasCamera && el.video.videoWidth) {
    src = el.video; w = el.video.videoWidth; h = el.video.videoHeight;
  } else if (el.still.classList.contains('on') && el.still.naturalWidth) {
    src = el.still; w = el.still.naturalWidth; h = el.still.naturalHeight;
  } else {
    return null;
  }

  var scale = Math.min(1, maxSide / Math.max(w, h));
  var cw = Math.round(w * scale), ch = Math.round(h * scale);

  el.canvas.width = cw;
  el.canvas.height = ch;
  el.canvas.getContext('2d').drawImage(src, 0, 0, cw, ch);
  return el.canvas.toDataURL('image/jpeg', 0.8);
}

/* 问模型：这是什么画面、该怎么拍。
 *
 * 整条链路的三道保险：
 *   一、服务端没配 / 超时 / 报错 → 退回本地兜底，用户只是少听几句好话
 *   二、模型说了废话（术语、空话、只给动作没为什么）→ checkReply 拦住，也退回兜底
 *   三、什么都失败 → 兜底卡只描述不建议，永远不会乱出主意
 *
 * 所以这个函数不可能让产品"说错话"，最差也只是"说得普通"。 */
function askModel() {
  if (S.asking) return;

  var image = grabFrame(512);
  if (!image) {
    el.caption.textContent = '还没有画面。';
    el.caption.classList.add('on');
    return;
  }

  S.asking = true;
  stopBeats();
  showWaiting();

  // 前端自己也卡一道，防止服务端没响应时一直转。
  // 比服务端的 12 秒略长一点，让服务端的错误信息有机会回来。
  var gaveUp = false;
  var giveUpTimer = setTimeout(function () {
    gaveUp = true;
    clearWaiting();
    S.asking = false;
    fallbackLocal('等太久了');
  }, 13000);

  fetch(SEE_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image: image,
      // prompt 里不含画面描述，因为图是直接送过去的，让模型自己看
      prompt: window.buildPrompt('（见附图）')
    })
  }).then(function (r) {
    return r.json();
  }).then(function (data) {
    if (gaveUp) return;
    clearTimeout(giveUpTimer);
    clearWaiting();
    S.asking = false;

    if (!data || !data.ok || !data.reply) {
      return fallbackLocal(data && data.error === 'NOT_CONFIGURED'
        ? '服务端还没配密钥'
        : '模型没答上来');
    }

    // 校验：挡术语、空话、只给动作没为什么、句子太长
    var check = window.checkReply(data.reply);
    if (!check.ok) {
      console.warn('模型回答没过校验：', check.问题);
      return fallbackLocal('模型说得不合规矩：' + check.问题.join('；'));
    }

    // 模型有时不给 wait，或给了个离谱的值。这里兜一道，
    // 否则分拍节奏会乱——而节奏是这个产品的脸。
    data.reply.beats.forEach(function (b, i) {
      var last = i === data.reply.beats.length - 1;
      if (typeof b.wait !== 'number' || b.wait < 800 || b.wait > 5000) {
        b.wait = last ? 0 : (b.type === '议论' ? 1500 : 2600);
      }
    });

    playBeats(data.reply);
  }).catch(function (err) {
    if (gaveUp) return;
    clearTimeout(giveUpTimer);
    clearWaiting();
    S.asking = false;
    fallbackLocal('连不上服务端');
  });
}

/* 退回本地。
 * 不弹错误框，不打断体验——用户只是听到一段更朴素的引导。
 * 原因记在控制台，调试时能看到。 */
function fallbackLocal(why) {
  console.info('[见山] 走本地兜底：' + why);
  stopBeats();

  // 本地还留着示范卡，随便挑一张当离线内容总比沉默好；
  // 但如果连示范都没有，就播"只描述不建议"的兜底卡。
  var ex = window.JIANSHAN_EXAMPLES;
  if (ex && ex.length) {
    var pick = ex[Math.floor(Math.random() * ex.length)];
    playBeats({
      题材: '离线',
      beats: pick.beats,
      深层: pick.深层 || null,
      影调: pick.影调
    });
  } else {
    playBeats(window.JIANSHAN_FALLBACK);
  }

  el.topicName.textContent = '离线';
}

/* ========== 6. 拍照、影调、原片 ========== */

function capture() {
  var src, w, h;

  if (S.hasCamera && el.video.videoWidth) {
    src = el.video; w = el.video.videoWidth; h = el.video.videoHeight;
  } else if (el.still.classList.contains('on') && el.still.naturalWidth) {
    src = el.still; w = el.still.naturalWidth; h = el.still.naturalHeight;
  } else {
    return null;
  }

  // 存下来的照片用大尺寸，跟送模型的 512px 是两回事
  var max = 1440;
  if (w > max) { h = Math.round(h * max / w); w = max; }

  el.canvas.width = w;
  el.canvas.height = h;
  el.canvas.getContext('2d').drawImage(src, 0, 0, w, h);
  return el.canvas.toDataURL('image/jpeg', 0.92);
}

/* 影调不是滤镜：它只改照片的情绪，不改人的脸，
 * 而且必须说出为什么这么调，原片永远留着。 */
function showResult(dataURL) {
  var tone = S.card && S.card.影调;
  var hasFilter = tone && tone.filter && tone.filter !== 'none';

  S.lastShot = { dataURL: dataURL, filter: hasFilter ? tone.filter : '' };
  S.showingOrigin = false;

  el.shot.src = dataURL;
  el.shot.style.filter = hasFilter ? tone.filter : 'none';

  if (hasFilter) {
    el.toneBadge.textContent = tone.name || '';
    el.toneBadge.classList.remove('hidden');
    el.toneBadge.style.opacity = '1';
    el.toneReason.textContent = tone.理由 || '';
    el.btnOrigin.classList.remove('hidden');
    el.btnOrigin.textContent = '看原片';
    say(tone.理由);
  } else {
    // 模型判断"这张不用调"时，不硬加影调。
    // 跟"没毛病就不硬找毛病"是同一条原则。
    el.toneBadge.classList.add('hidden');
    el.toneReason.textContent = (tone && tone.理由) || '就这样，不用调。';
    el.btnOrigin.classList.add('hidden');
  }

  el.camera.classList.add('hidden');
  el.result.classList.remove('hidden');
}

function toggleOrigin() {
  if (!S.lastShot) return;
  S.showingOrigin = !S.showingOrigin;
  el.shot.style.filter = S.showingOrigin ? 'none' : (S.lastShot.filter || 'none');
  el.btnOrigin.textContent = S.showingOrigin ? '看调过的' : '看原片';
  el.toneBadge.style.opacity = S.showingOrigin ? '0.3' : '1';
}

/* ========== 手动选题材 ==========
 * 模型接通后这里不再是主路径，但保留两个用处：
 *   一、没网 / 没配密钥时还能演示
 *   二、用户想换个拍法时自己挑 */

function buildPicker() {
  if (el.pickerList.children.length) return;

  var frag = document.createDocumentFragment();
  var ex = window.JIANSHAN_EXAMPLES || [];

  var ai = document.createElement('button');
  ai.className = 'picker-item';
  ai.innerHTML = '让它自己看<small>把这一帧交给它，听它怎么说</small>';
  ai.onclick = function () {
    el.picker.classList.add('hidden');
    askModel();
  };
  frag.appendChild(ai);

  ex.forEach(function (card) {
    var b = document.createElement('button');
    b.className = 'picker-item';
    b.innerHTML = (card.画面 || '').slice(0, 14) + '…<small>' + card.动人在哪 + '</small>';
    b.onclick = function () {
      el.picker.classList.add('hidden');
      playBeats({ 题材: '示范', beats: card.beats, 深层: card.深层, 影调: card.影调 });
    };
    frag.appendChild(b);
  });

  var fb = document.createElement('button');
  fb.className = 'picker-item';
  fb.innerHTML = '说不出是什么<small>那就只说看见的，不给建议</small>';
  fb.onclick = function () {
    el.picker.classList.add('hidden');
    playBeats(window.JIANSHAN_FALLBACK);
  };
  frag.appendChild(fb);

  el.pickerList.appendChild(frag);
}

/* ========== 事件 ========== */

el.btnStart.onclick = function () {
  unlockSpeech();          // 必须在这个点击里，错过就没声音了
  buildPicker();

  startCamera().then(function () {
    el.gate.classList.add('hidden');
    el.camera.classList.remove('hidden');
    askModel();            // 一进来就让它自己看
  }).catch(function (err) {
    el.gateNote.textContent = err && err.message === 'INSECURE'
      ? '这个页面不是 https 打开的，浏览器不给用摄像头。可以先从相册选一张试试。'
      : '没拿到摄像头权限。可以先从相册选一张试试。';
    el.btnStart.textContent = '从相册选一张';
    el.btnStart.onclick = function () { el.fileInput.click(); };
  });
};

el.fileInput.onchange = function (e) {
  var file = e.target.files && e.target.files[0];
  if (!file) return;
  useLocalFile(file);
  el.gate.classList.add('hidden');
  el.camera.classList.remove('hidden');
  // 等图片真的解码完再送给模型，否则抓到空白
  el.still.onload = function () { askModel(); };
};

el.btnTopic.onclick = function () {
  stopBeats();
  buildPicker();
  el.picker.classList.remove('hidden');
};
el.btnPickerClose.onclick = function () { el.picker.classList.add('hidden'); };

el.btnWhy.onclick = function () {
  if (!S.card || !S.card.深层) return;
  el.deepTitle.textContent = S.card.题材 || '为什么';
  el.deepBody.textContent = S.card.深层;
  el.deep.classList.remove('hidden');
};
el.btnDeepClose.onclick = function () { el.deep.classList.add('hidden'); };

/* 重说 = 重新看一遍。画面可能已经变了，所以是重新问，不是重播。 */
el.btnAgain.onclick = function () { askModel(); };

el.btnMute.onclick = function () {
  S.muted = !S.muted;
  el.btnMute.textContent = S.muted ? '开声音' : '静音';
  if (S.muted) hushSpeech();
};

el.btnShutter.onclick = function () {
  stopBeats();
  var data = capture();
  if (!data) {
    el.caption.textContent = '还没有画面。';
    el.caption.classList.add('on');
    return;
  }
  showResult(data);
};

el.btnOrigin.onclick = toggleOrigin;

/* 收起来：拍完就收，不停在看照片的界面上。
 * 这是"见山还是山"——照片收好，抬头继续走。 */
el.btnKeep.onclick = function () {
  el.result.classList.add('hidden');
  el.camera.classList.remove('hidden');
  el.caption.classList.remove('on');
  el.beatType.classList.remove('on');
  el.btnShutter.classList.remove('ready');
};

/* 开场先告一声环境够不够 */
(function () {
  if (!secureOK()) {
    el.gateNote.textContent = '提示：当前不是 https 环境，摄像头可能用不了，可以用相册的照片试。';
  }
})();
