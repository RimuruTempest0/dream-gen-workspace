# TOKEN源头（ai526.com）API 调研报告

调研日期：2026-11-24。只读了公开文档页，没有注册、登录或调用任何接口。WebFetch 返回的是页面摘要，不是逐字原文，关键字段请再对照原页确认。

## 1. 通用：鉴权、Base URL、错误、限速、计费

- **Base URL**
  - OpenAI 协议：`https://api.ai526.com/v1`，`/v1` 必须带上。来源：https://ai526.com/docs/standard-api 、https://ai526.com/docs/openai-protocol
  - Anthropic 协议：`https://api.ai526.com`（不带 `/v1`），SDK 会自己拼上 `/v1/messages`。来源：https://ai526.com/docs/anthropic-protocol
- **鉴权**
  - `Authorization: Bearer sk-...`，也可以用 `x-api-key: sk-...`，两者等价。两个头同时出现且值不一样时，请求会被拒绝。来源：https://ai526.com/docs/openai-protocol 、https://ai526.com/docs/faq
  - 同一把 Key 两种协议都能用。来源：https://ai526.com/docs/api
  - 每个响应都带 `x-request-id`。
- **错误格式**
  - OpenAI 协议：`{"error":{"message","type","param","code"}}`。错误码有：400 invalid_request_error、401 invalid_api_key、402 insufficient_quota、403 model_not_allowed、404 model_not_found、413 request_too_large（JSON ≤32MB，multipart ≤50MB）、429 rate_limit_exceeded / key_quota_exceeded、500 api_error、502 upstream_error、503 no_available_channel。来源：https://ai526.com/docs/openai-protocol
  - https://ai526.com/docs/api 给的是简化格式 `{"error":{"code","message"}}`，和上面的完整格式可以对上。
  - Anthropic 协议：`{"type":"error","error":{"type","message"},"request_id"}`。流式过程中出错会以 `event: error` 下发，此时 HTTP 状态仍是 200。来源：https://ai526.com/docs/anthropic-protocol
- **限速**
  - 按 Key 或分组设 RPM，超限返回 429。
  - 响应头有 `x-ratelimit-limit-requests`、`x-ratelimit-remaining-requests`、`x-ratelimit-reset-requests`；429 时另带 `Retry-After`。
  - 具体数值：未写明。来源：https://ai526.com/docs/openai-protocol 、https://ai526.com/docs/faq
- **失败是否计费**
  - 4xx 和 5xx 一律不扣费；网关换线重试不额外收费。来源：https://ai526.com/docs/pricing-rules 、https://ai526.com/docs/faq
  - 视频任务失败时，自动退回预扣金额。来源：https://ai526.com/docs/api
  - https://ai526.com/docs/pricing-rules 本身没有提到异步视频任务失败后怎么退款。
- **计费公式**
  - 媒体类：单价 × 张数、秒数或次数。来源：https://ai526.com/docs/pricing-rules
  - 余额 ≤ 0 时返回 402。

## 2. 视频生成

- **端点**：异步任务，OpenAI `/v1/videos` 风格。来源：https://ai526.com/docs/api
  - `POST /v1/videos`：创建，返回 `{"id":"video_xxxxx","status":"queued"}`
  - `GET /v1/videos/{id}`：查询，返回 `status`、`progress`，完成后返回 `video_url`
  - `GET /v1/videos/{id}/content`：代理下载成片
- **状态值**：`queued` / `processing` / `completed` / `failed`。来源：https://ai526.com/docs/api
- **请求字段**（来源：https://ai526.com/docs/api ，各模型页相同）
  - `model`、`prompt`：必填
  - `seconds`：string 或 int；支持哪些值由模型决定，不支持会报错
  - `size`：如 `1280x720`；等价写法有 `resolution` / `ratio` / `aspect_ratio`
  - `input_reference`：单张首帧，可以是 URL 字符串，也可以是 `{"url"|"image_url"|"file_id": ...}`
  - `extra.reference_images`：数组，每项可标角色 `first_frame` / `last_frame` / `reference_image`
  - `extra.reference_videos`、`extra.reference_audios`：URL 或 `{"url":...}`
  - `extra.aspect_ratio`：如 16:9 / 9:16 / 1:1
  - `extra.resolution`：480p / 720p / 1080p / 2k
  - `extra.fps`、`seed`、`negative_prompt`、`watermark`、`generate_audio`：后两类"仅确认支持的模型"可用
- **首帧和尾帧怎么传（关键）**
  - 文档明确写了参考素材"以 URL 或对象传入，不是文件上传"。来源：https://ai526.com/docs/api 、https://ai526.com/docs/models/h3-audio
  - 视频端点能不能接 base64 / data URI：未写明。
  - `file_id` 有矛盾：https://ai526.com/docs/api 把它列为可选写法，但 https://ai526.com/docs/openai-protocol 说网关是无状态的，没有 Files API，引用 `file_id` 会返回 400。
  - 结论：实际上需要一个公网可访问的图片 URL。
- **保留期**：未写明。
- **输出格式**：未写明是不是 mp4，只说通过 `video_url` 或 `/content` 取回。
- **模型**（来源：https://ai526.com/pricing 和各 `/docs/models/<id>` 页）

| 模型族 | 型号 | 时长 | 分辨率 | 首尾帧 | 价格 |
|---|---|---|---|---|---|
| MiniMax H3 | h3-turbo | 3–15s | 480P/608P | 描述写"不支持首尾帧" | ¥0.03/秒起 |
| MiniMax H3 | h3-enhanced、h3-multimode、h3-nosub（无字幕线路）、h3-audio（"九图三音"）、h3-multimode-audio（"带音频"） | 3–15s | 480P/768P/1088P/1440P | 描述写"不支持参考视频和首尾帧"，参数表却列出了 first/last_frame，互相矛盾 | ¥0.07/秒起；-fast 版 ¥0.05/秒起 |
| Seedance 按秒线路 | doubao-seedance-2-0_9 / _0 | 4–15s | 720p/480p/1080p | 支持首帧，并有 last_frame 角色 | ¥0.39/秒起 |
| Seedance 按秒线路 | 2-0-fast_6 | 4–15s | 720p/480p | 同上 | ¥0.17/秒起 |
| Seedance 按秒线路 | 2-0-mini_6/_3/_2 | 4–15s | 720p/480p | 同上 | ¥0.081/秒起 |
| Seedance 按秒线路 | 2-5_9 / _0 | 未写明 | 未写明 | 同上 | ¥0.57/秒起 |
| Seedance 按 token 线路 | doubao-seedance-2-0（-ark/-aicc）、-fast、-mini、2-5 | 未写明 | 未写明 | 同上 | 输出 ¥23 / ¥9.0 / ¥4.2 / ¥34 每 1M tokens（https://ai526.com/models 页显示略低："¥21起"等） |

  - h3 各型号见 https://ai526.com/docs/models/h3-turbo 、https://ai526.com/docs/models/h3-enhanced 、https://ai526.com/docs/models/h3-nosub 、https://ai526.com/docs/models/h3-multimode-audio
  - Seedance 各型号见 https://ai526.com/docs/models/doubao-seedance-2-0_9 、https://ai526.com/docs/models/doubao-seedance-2-0-fast_6 、https://ai526.com/docs/models/doubao-seedance-2-0-mini_6 、https://ai526.com/docs/models/doubao-seedance-2-5
  - Seedance 用参考视频另收附加费。
  - Sora、Veo、Kling、海螺品牌：没有上架。https://ai526.com/models 视频分类只有 5 个。
- **自带音频**
  - 所有模型页都没有确认支持 `generate_audio`，能不能关也未写明。
  - "h3-*-audio"只写了"带音频线路"，最多 3 段参考音频，没说会不会生成配音或音效。
  - 其余 h3 线路是否烧录字幕：未写明。h3-nosub 叫"无字幕线路"，这暗示其他线路可能带字幕。
- **示例**：所有模型页都只有一个相同模板，没有响应 JSON 示例：

```bash
curl https://api.ai526.com/v1/videos -H "Authorization: Bearer sk-你的Key" -H "Content-Type: application/json" \
  -d '{"model":"h3-nosub","prompt":"a cat running in the rain","seconds":"4"}'
# 轮询 GET /v1/videos/{video_id}；下载 GET /v1/videos/{video_id}/content
```

## 3. 音频

- **TTS**
  - https://ai526.com/docs/openai-protocol 的端点表里列出了 `POST /v1/audio/speech`（TTS）和 `POST /v1/audio/transcriptions`（multipart）。
  - 但没有参数、模型、音色、语速、输出格式、文本上限的说明。
  - https://ai526.com/models 的"语音"分类是 0 个模型，https://ai526.com/pricing 也没有任何 TTS 或 STT 价格。
  - 中文音色：未写明。实际能用的 TTS 模型：未写明，目前看来没有。
- **语音转文字**：端点存在，时间戳（`timestamp_granularities`、srt/vtt）：未写明，也没有可用模型。
- **音乐生成**：没有。Suno 等都未出现。来源：https://ai526.com/models 、https://ai526.com/pricing
- **h3-audio 系列**：是视频模型，不是 TTS。来源：https://ai526.com/docs/models/h3-audio

## 4. 图像生成

- 兼容 OpenAI Images。来源：https://ai526.com/docs/api 、https://ai526.com/docs/models/gpt-image-2
  - `POST /v1/images/generations`：字段有 model、prompt、n、size，`response_format` 可选 url 或 b64_json
  - `POST /v1/images/edits`：multipart，`image` 字段可重复传，最多 16 张
  - URL 有效期：未写明
- 模型：
  - gpt-image-2：¥0.02/次
  - gpt-image-2.5/2.6 的 flare、sunburst 系列：¥0.01–0.014/张
  - 带 -r 后缀的线路：¥0.012/张起
  - gemini-3-pro-image-preview：¥0.11/张
  - gemini-3.1-flash-image-preview、gemini-nano-banana-2.1：¥0.067–0.10/张
  - nano-banana-pro：¥0.10/张起
  - 来源：https://ai526.com/pricing

## 5. LLM

- 提供 Anthropic Messages 兼容接口。来源：https://ai526.com/docs/anthropic-protocol
  - `POST /v1/messages`：支持流式、工具调用、图片（base64/url）、PDF、thinking
  - `POST /v1/messages/count_tokens`：免费
  - `GET /v1/models`
  - 不支持服务端工具（web_search 等）和 Files API
  - prompt caching 在协议页未写明；https://ai526.com/docs/pricing-rules 说 Claude 有缓存读取价
- 也有 `/v1/chat/completions`。`/v1/responses` 暂不可用。来源：https://ai526.com/docs/standard-api
- 模型：
  - Claude：Opus 5.5 / 5 / 4.8 / 4.7 / 4.6，Sonnet 5.5 / 5 / 4.6，Fable 5 / 5.1
  - GPT：6.2 / 6.1 / 6 / 5.6 系列
  - 其他：Gemini 3.1 / 3.5-flash、DeepSeek V4、GLM-5.3、Kimi K2.6 / K3
  - 例：Claude Sonnet 5 输入 ¥6.2起/M tokens，输出 ¥31起/M tokens
  - 来源：https://ai526.com/models

## 6. 价格汇总

- 视频：见第 2 节表格。h3 线路 ¥0.03–0.07/秒起，Seedance 按秒线路 ¥0.081–0.57/秒起。
- 文档说按所选分辨率计价，但没有列出各分辨率的分档价，只有"起"价。
- TTS：无价格。音乐：无。

## 对我们最关键的结论

1. **首帧不能用文件上传。** 视频参考图只接受 URL 或对象，文档明确写了不是文件上传；没有 Files API，`file_id` 的说法互相矛盾；base64 未写明。我们需要先把首帧放到公网 URL（比如自己的对象存储），或者先实测 data URI 能不能用。
2. **5–10 秒片段：** 首尾帧场景优先选 doubao-seedance-2-0-fast_6（¥0.17/秒，4–15s，720p，有 first/last_frame 角色）或 mini_6（¥0.081/秒）。h3 系列便宜（¥0.03–0.07/秒，3–15s），但描述写了"不支持首尾帧"，只适合单首帧或参考图。
3. **自带音频：** 没有任何模型确认支持 `generate_audio`，能不能关也未写明，要做小额实测。
4. **TTS：** 有 `/v1/audio/speech` 端点，但没有上架模型、没有中文音色、没有价格，目前不能用来做中文旁白。
5. **音乐生成：** 没有。**语音转文字（字幕时间轴）：** 端点在，但没有模型和参数。
6. **图像和 LLM：** 都可以直接接。图像走 OpenAI Images（edits 用 multipart），LLM 走 Anthropic `/v1/messages`。
7. **计费与限速：** 失败请求不扣费，视频任务失败自动退款；限速数值未写明，靠 `x-ratelimit-*` 头读取。
