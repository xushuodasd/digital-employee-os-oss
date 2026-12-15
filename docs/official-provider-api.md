# 七曜官方模型接口核对

核对日期为 2026 年 12 月 2 日。本文记录 DeepSeek、OpenAI、智谱 BigModel 和阿里云百炼的上游协议及本地验收边界。七曜桌面端继续使用统一的官方模型目录和调用接口。供应商能力由具体的模型、地域和工作空间决定。[官方模型设计](qiyao-model-settings.md)

## DeepSeek V4.1 Flash

- 直连选择 DeepSeek 渠道，API 根地址填写 `https://api.deepseek.com`。官方模型 ID 为 `deepseek-flash`，当前对应 DeepSeek-V4.1-Flash-1017。网关查询 `GET /models`，通过 Responses API 调用模型。[模型与价格](https://api-docs.deepseek.com/quick_start/pricing/) · [模型列表](https://api-docs.deepseek.com/api/list-models/) · [Responses API](https://api-docs.deepseek.com/api/create-response/)
- 通过聚合网关接入时，选择「OpenAI 兼容网关」并使用该供应商目录返回的完整模型 ID。目录可能返回 `deepseek/deepseek-flash` 一类带厂商前缀的 ID。
- 在「模型配置」可将同一个上游连接和模型 ID 映射到多个调用 ID，例如 `glm5.3`。每个映射可单独编辑显示名称，以及每 100 万输入、输出 Token 的客户点数价格。网关最多保存 128 个逻辑模型。批量建立的映射保存为草稿，模板初始能力为聊天，每条映射通过链路测试后才能发布。

## OpenAI

- 对话、推理、工具、图片与文件输入使用 Responses API。函数调用与函数结果用调用 ID 关联。服务端联网搜索通过 `web_search` 工具启用，展示搜索结果时须保留并呈现来源引用。[Responses API](https://developers.openai.com/api/reference/resources/responses/methods/create/) · [函数调用](https://developers.openai.com/api/docs/guides/function-calling) · [联网搜索](https://developers.openai.com/api/docs/guides/tools-web-search)
- 文件录音转写使用 `POST /v1/audio/transcriptions` 和 multipart 文件。当前官方首选模型为 `gpt-transcribe`，转写响应按模型返回相应的用量字段。[录音转写](https://developers.openai.com/api/docs/guides/speech-to-text) · [转写接口](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create/)
- 网关将调用方的带点工具名映射为 API 接受的函数名，再还原工具调用名称。七曜转写按已校验的 WAV 输入时长预留并结算。供应商账单的 Token 或取整时长按供应商口径核对。联网搜索计费优先采用响应提供的请求数。[OpenAI 转写接口](https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create/) · [OpenAI 适配实现](../apps/ai-gateway/internal/gateway/official_openai.go)
- 网关从 Responses 的 `url_citation` 注释提取 HTTPS 来源，去重后通过普通回包和流式结束事件的 `sources` 提供给七曜「网页来源」。搜索用量继续按原口径计算。真实渠道上线前复验来源打开及实际计量。语音合成需接入官方 Realtime 语音。长耗时图片生成需核对端到端超时。[联网搜索](https://developers.openai.com/api/docs/guides/tools-web-search#output-and-citations) · [语音合成](https://developers.openai.com/api/docs/guides/text-to-speech) · [停用公告](https://developers.openai.com/api/docs/deprecations)

## 智谱 GLM

- 中国大陆开放平台使用 `https://open.bigmodel.cn`。对话补全使用 `/api/paas/v4/chat/completions`，模型决定可用模态和工具。对话内的原生联网搜索使用 `web_search` 工具。[对话补全](https://docs.bigmodel.cn/api-reference/模型-api/对话补全) · [联网搜索](https://docs.bigmodel.cn/cn/guide/tools/web-search)
- 网关按 GLM 支持的 `auto` 方式发起函数调用。带点工具名在上游调用时使用合法别名，在同步和流式结果中还原。搜索在有来源结果时计量，流式来源仍需凭真实渠道验证。录音转写由已校验的 WAV 计算时长，单次不超过 30 秒。[函数调用](https://docs.bigmodel.cn/cn/guide/capabilities/function-calling) · [流式消息](https://docs.bigmodel.cn/cn/guide/capabilities/streaming) · [语音转文本](https://docs.bigmodel.cn/api-reference/模型-api/语音转文本)
- 文件解析使用 `glm-ocr`，以返回的页数和 Token 对账，输入限 PDF、JPEG 和 PNG。供应商的 `prime-sync` 按解析页数计费，响应缺少实际页数，因此保留为待接入能力。GLM 视频接口的示例使用视频 URL，七曜上传视频文件仍需匹配可接受字节附件的路径。[同步文件解析](https://docs.bigmodel.cn/cn/guide/tools/file-parser-sync) · [文档解析](https://docs.bigmodel.cn/api-reference/模型-api/文档解析) · [视觉](https://docs.bigmodel.cn/cn/guide/capabilities/vision)

## 阿里云百炼 Qwen

- DashScope 按文本与多模态模型选择不同生成端点。业务空间专属域名与 API Key 须匹配工作空间和地域。支持思考的部分模型要求流式输出。网关以响应中的非空来源确认检索成功，供应商返回搜索意图时可能没有检索到结果。[DashScope API](https://help.aliyun.com/zh/model-studio/qwen-api-via-dashscope) · [联网搜索](https://help.aliyun.com/zh/model-studio/web-search)
- 网关对支持 PDF 理解的模型直接提交 PDF 字节，按上游支持的 256 页上限预留，成功后按上游解析页数计量。同步 WAV 转写适配 `qwen-audio-3.0-asr-flash`，按返回时长计量。生图结果使用供应商的 HTTPS 链接。[PDF 理解](https://help.aliyun.com/zh/model-studio/pdf-understanding) · [同步录音转写](https://help.aliyun.com/zh/model-studio/qwen-audio-asr-http-api) · [同步生图](https://help.aliyun.com/zh/model-studio/qwen-image-api)
- 语音合成先从供应商签名的 OSS 地址读取并校验 WAV，单次结果最多 12 MiB。成功后结算点数，并返回桌面可播放和保存的内联音频。下载或校验失败时释放预扣。[Qwen Audio 语音合成](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-http-api) · [Qwen-TTS](https://help.aliyun.com/zh/model-studio/qwen-tts-api)

## OpenAI 兼容的聚合供应商

为聚合网关选择 `openai_compatible`。填写供应商的 HTTPS API 根地址，例如 `https://openrouter.ai/api/v1`。后台在此路径下查询 `GET /models` 并调用 `POST /chat/completions`。只填写域名时，网关默认使用 `/v1`。模型 ID 按上游原样保存，包括斜杠前的厂商名；目录可同时返回多家厂商的模型。[OpenRouter 模型列表](https://openrouter.ai/docs/api/api-reference/models/get-models) · [OpenRouter 接入说明](https://openrouter.ai/developers)

当前适配聊天、工具调用及图片理解，分别验证后可发布。流式调用通过 `stream_options.include_usage` 请求计量，兼容渠道需要返回输入和输出 Token 数，计量总数须大于零。供应商明确返回的单项零值可参与计量，缺少用量时测试失败。OpenAI 官方渠道继续使用 Responses API。

## 运营后台查询模型列表

运营账号可以使用已保存并启用的渠道凭据查询模型 ID。OpenAI 使用 `GET /v1/models`，DeepSeek 使用 `GET /models`。百炼使用已保存的受支持业务空间专属地址或美国地域地址上的 `GET /api/v1/models` 分页读取。后台最多提供 512 个可选 ID，实际使用权限和能力仍需通过链路测试。智谱和未支持的百炼地址可手动输入模型 ID。[OpenAI 模型列表](https://developers.openai.com/api/reference/resources/models/methods/list/) · [DeepSeek 模型列表](https://api-docs.deepseek.com/api/list-models/) · [百炼查询模型列表](https://help.aliyun.com/zh/model-studio/list-models)

## 验收

「模型配置」的链路测试覆盖聊天、推理、工具、联网搜索及图片和视频理解的普通回包与 SSE。两种响应都须提供已配置计费单位的用量。SSE 须送达文本或对应的工具调用，并按上游协议结束。工具测试须返回函数调用，联网搜索测试须确认上游执行了搜索。通常每项能力发送两次请求，百炼推理使用一次原生 SSE 请求。每次上游请求均可能产生供应商费用，付费测试须取得当次授权。媒体任务继续使用对应上游接口验证。此前保存的验证结果继续有效，运营可重新测试既有链路以核对 SSE。

网关分别读取输入和输出 Token。客户价格或上游成本配置了某项 Token 单位，链路验证和结算都要求上游明确提供该项计数，零值也有效。仅有总数时，网关无法计量输入或输出。对于 GLM 和百炼的 SSE，采用最新一条包含 Token 计数的事件，纯文本或只含其他元数据的事件保留上一次计量。按次、页数等单位继续使用相应的计量来源。

媒体调用在预扣和发往上游前检查已验证链路的附件与文本限制。存在兼容链路时，跳过无法接收该输入的链路。模型的已验证链路均不兼容时返回请求错误，兼容链路暂时不可用时返回可用性错误。使用相同幂等键重试同一请求时沿用已有调用记录。

本地使用模拟上游核对请求、流式事件、结果和计费用量。生产启用某项能力前，由模型运营在「模型配置」使用对应渠道的有效凭据测试链路，再用隔离组织验证目录、调用和结算。[生产配置与验收](../deploy/cloud/README.md#七曜官方模型)
