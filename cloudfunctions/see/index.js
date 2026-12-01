/* 见山 · 云函数（CloudBase 版）
 *
 * 和 api/see.js 做的是同一件事：帮网页转发一次模型请求，密钥不进网页。
 * 区别只在"外壳"——CloudBase 云函数用 exports.main 接收 event，
 * 不是 Vercel 那套 (req, res)。核心逻辑完全一样。
 *
 * 部署后会得到一个 HTTP 触发路径，前端调它即可。
 *
 * 环境变量（在 CloudBase 控制台的云函数配置里填）：
 *   VISION_API_URL   模型接口地址
 *   VISION_API_KEY   密钥
 *   VISION_MODEL     模型名
 */

const API_URL = process.env.VISION_API_URL || '';
const API_KEY = process.env.VISION_API_KEY || '';
const MODEL = process.env.VISION_MODEL || 'glm-4v-plus-0111';

const TIMEOUT_MS = 12000;
const MAX_TOKENS = Number(process.env.VISION_MAX_TOKENS || 900);

exports.main = async function (event) {
  // CloudBase 的 HTTP 触发会把请求体放在 event.body（字符串），
  // 直接调用时则整个 event 就是参数对象。两种都兼容。
  let body = event;
  if (event && typeof event.body === 'string') {
    try { body = JSON.parse(event.body); } catch (e) { body = null; }
  } else if (event && event.body && typeof event.body === 'object') {
    body = event.body;
  }

  if (!API_URL || !API_KEY) {
    return {
      ok: false,
      error: 'NOT_CONFIGURED',
      hint: '云函数还没配 VISION_API_URL / VISION_API_KEY'
    };
  }

  if (!body || !body.image || !body.prompt) {
    return { ok: false, error: '缺 image 或 prompt' };
  }

  if (body.image.length > 900000) {
    return { ok: false, error: '图太大了，请先缩小' };
  }

  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);

  try {
    const upstream = await fetch(API_URL, {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + API_KEY
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        temperature: 0.7,
        messages: [{
          role: 'user',
          content: [
            // 图片在前、文字在后，这是 GLM 视觉模型的要求
            { type: 'image_url', image_url: { url: body.image } },
            { type: 'text', text: body.prompt }
          ]
        }]
      })
    });

    clearTimeout(timer);

    if (!upstream.ok) {
      const detail = await upstream.text();
      return {
        ok: false,
        error: 'UPSTREAM_' + upstream.status,
        detail: detail.slice(0, 200)   // 只回前 200 字，不吐完整响应
      };
    }

    const data = await upstream.json();
    const text = data && data.choices && data.choices[0] &&
                 data.choices[0].message && data.choices[0].message.content;

    if (!text) return { ok: false, error: 'EMPTY_REPLY' };

    // 模型常用 ```json 包裹结果，剥掉再解析
    const cleaned = text.replace(/```json\s*/gi, '').replace(/```/g, '').trim();
    let reply;
    try {
      reply = JSON.parse(cleaned);
    } catch (e) {
      const m = cleaned.match(/\{[\s\S]*\}/);
      if (m) {
        try { reply = JSON.parse(m[0]); } catch (e2) { reply = null; }
      }
    }

    if (!reply || !reply.beats) {
      return { ok: false, error: 'BAD_JSON', raw: cleaned.slice(0, 300) };
    }

    return { ok: true, reply: reply };

  } catch (err) {
    clearTimeout(timer);
    const isTimeout = err && err.name === 'AbortError';
    return { ok: false, error: isTimeout ? 'TIMEOUT' : 'FETCH_FAILED' };
  }
};
