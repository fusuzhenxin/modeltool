const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function api(fetch) {
  const context = vm.createContext({ fetch, TextDecoder, URL, location: { protocol: "https:", origin: "https://fixture.invalid" }, UI: { offlineForward: () => "offline", gatewayWait: () => "", platformStop: () => "" } });
  vm.runInContext(fs.readFileSync("js/engine.js", "utf8"), context);
  return vm.runInContext("Api", context);
}
const options = { baseUrl: "https://upstream.invalid/v1", apiKey: "fixture-key", model: "fixture-model", system: "test", user: "test", long: true };

test("无上限时兼容接口省略长度，Messages 保留必填预算，自定义值可覆盖模型默认预算", async () => {
  for (const [limit, extras] of [[0, {}], [0, {long:false}], [0, {bare:true}], [0, {baseUrl:"https://api.anthropic.com/v1/messages"}], [16384, {long:false}]]) {
    const sent = [];
    const instance = api(async (_, request) => {
      sent.push(JSON.parse(request.body).payload);
      return new Response(JSON.stringify({choices:[{message:{content:"A"}}],content:[{type:"text",text:"A"}]}), {headers:{"Content-Type":"application/json"}});
    });
    instance.outputTokenLimit = limit;
    assert.equal(await instance.complete({...options,model:"gpt-6-astra",...extras}),"A");
    assert.equal(sent.length,1);
    if (extras.baseUrl?.endsWith("/messages")) {
      assert.equal(sent[0].max_tokens,8192);
    } else if (limit === 0) {
      assert.equal(Object.hasOwn(sent[0],"max_tokens"),false);
      assert.equal(Object.hasOwn(sent[0],"max_completion_tokens"),false);
    } else assert.equal(sent[0].max_tokens,limit);
  }
});

test("推理模型的短答题保留推理预算，兼容普通模型及作品请求的原有预算", async () => {
  for (const [model, long, limit] of [["gpt-6-astra", false, 4096], ["gpt-5.6-sol", false, 4096], ["o3-mini", false, 4096], ["gpt-4.1", false, 256], ["fixture-model", false, 256], ["gpt-6-astra", true, 8192]]) {
    const sent = [];
    const content = await api(async (_, request) => {
      sent.push(JSON.parse(request.body).payload);
      return new Response(JSON.stringify({ choices: [{ message: { content: "A" } }] }), { headers: { "Content-Type": "application/json" } });
    }).complete({ ...options, model, long });
    assert.equal(content, "A");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].max_tokens, limit, model);
    assert.equal(sent[0].temperature, long ? 0.4 : 0);
  }
});
test("Claude 两种协议的答题默认预留推理额度，并保留显式配置", async () => {
  for (const baseUrl of ["https://upstream.invalid/v1", "https://upstream.invalid/v1/messages"]) {
    for (const limit of [undefined, 256, 0]) {
      const sent = [];
      const instance = api(async (_, request) => {
        sent.push(JSON.parse(request.body).payload);
        return new Response(JSON.stringify({content:[{type:"thinking",thinking:"private"},{type:"text",text:"A"}],choices:[{message:{content:"A"}}]}));
      });
      instance.outputTokenLimit = limit;
      assert.equal(await instance.complete({...options, baseUrl, model:"claude-sonnet-5", long:false}), "A");
      assert.equal(sent.length, 1);
      assert.equal(sent[0].max_tokens, limit === 0 && !baseUrl.endsWith("/messages") ? undefined : limit || 4096);
    }
  }
});

test("自动和手动协议在转发地址、请求结构与解析响应时保持一致", async () => {
  for (const [baseUrl, protocol, expected] of [
    ["https://api.anthropic.com", "auto", "https://api.anthropic.com/v1/messages"],
    ["https://relay.example/v1/messages/", "auto", "https://relay.example/v1/messages"],
    ["https://relay.example/v1", "anthropic", "https://relay.example/v1/messages"],
    ["https://relay.example/prefix/v1/chat/completions", "anthropic", "https://relay.example/prefix/v1/messages"],
    ["https://relay.example/v1/messages", "openai", "https://relay.example/v1/chat/completions"],
    ["https://notanthropic.com", "auto", "https://notanthropic.com/v1/chat/completions"],
    ["https://relay.example/v1", "auto", "https://relay.example/v1/chat/completions"]
  ]) {
    const native = expected.endsWith("/messages");
    let sent;
    const instance = api(async (_, request) => {
      sent = JSON.parse(request.body);
      return Response.json(native ? {content:[{type:"text",text:"A"}]} : {choices:[{message:{content:"A"}}]});
    });
    assert.equal(await instance.complete({...options,baseUrl,protocol,model:"claude-test",long:false}),"A");
    assert.equal(sent.baseUrl, expected);
    assert.equal(sent.payload.system, native ? options.system : undefined);
    assert.equal(sent.payload.messages[0].role, native ? "user" : "system");
  }
});

test("只有思考且输出耗尽时给出明确原因，不自动加额度重试或泄露思考内容", async () => {
  let calls = 0;
  const instance = api(async () => {
    calls++;
    return new Response(JSON.stringify({content:[{type:"thinking",thinking:"private-key"}],stop_reason:"max_tokens"}));
  });
  await assert.rejects(instance.complete({...options,baseUrl:"https://upstream.invalid/v1/messages",long:false}), error => {
    assert.equal(error.code,"output_exhausted");
    assert.match(error.message,/提高单次输出/);
    assert.doesNotMatch(error.message,/private-key/);
    return true;
  });
  assert.equal(calls,1);
});

test("流式输出保留截断原因，空响应与额度耗尽分开", async () => {
  for (const [baseUrl,events] of [
    ["https://upstream.invalid/v1/messages", sse({type:"content_block_delta",delta:{type:"thinking_delta",thinking:"private"}})+sse({type:"message_delta",delta:{stop_reason:"max_tokens"}})+sse({type:"message_stop"})],
    ["https://upstream.invalid/v1",sse({choices:[{delta:{reasoning_content:"private"},finish_reason:"length"}]})]
  ]) {
    await assert.rejects(api(async () => response(envelope(events))).complete({...options,baseUrl}), {code:"output_exhausted"});
  }
  await assert.rejects(api(async () => new Response('{"choices":[{"message":{"content":""},"finish_reason":"stop"}]}')).complete({...options,long:false}), {code:"empty_response"});
});

test("本站无上限仍被上游截断时准确说明来源，不提示用户配置前台或自动重发", async () => {
  let calls = 0;
  const instance = api(async () => {
    calls++;
    return new Response(JSON.stringify({ choices: [{ message: { content: "", reasoning_content: "private" }, finish_reason: "length" }] }));
  });
  instance.outputTokenLimit = 0;
  await assert.rejects(instance.complete({ ...options, long: false }), error => {
    assert.equal(error.code, "output_exhausted");
    assert.match(error.message, /接口达到自身的输出 Token 上限/);
    assert.match(error.message, /本站未设置输出长度限制/);
    assert.doesNotMatch(error.message, /接口设置|提高单次输出|private/);
    return true;
  });
  assert.equal(calls, 1);
});
const sse = (value) => "data: " + JSON.stringify(value) + "\n\n";
const envelope = (text, end = true, status = 200) => sse({ type: "status", status }) + sse({ type: "chunk", text }) + (end ? sse({ type: "end" }) : "");
function response(text, bytewise = false) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({ start(controller) {
    if (bytewise) for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    else controller.enqueue(bytes);
    controller.close();
  } }), { headers: { "X-ModelTool-Stream": "1", "Content-Type": "text/event-stream" } });
}

test("骑车排队位置不混入作品，普通长请求不占用骑车队列", async () => {
  const seen = [], kinds = [];
  const instance = api(async (_, request) => {
    const data = JSON.parse(request.body);
    kinds.push(data.testKind);
    assert.equal(Object.hasOwn(data.payload, "testKind"), false);
    const updates = [3, 2, 1, 0].map((position, i) => sse({ type: "queue", position, elapsed: 5 + 5*i })).join("");
    return response(updates + envelope(JSON.stringify({ choices: [{ message: { content: "HTML" } }] })), true);
  });
  assert.equal(await instance.complete({ ...options, testKind: "pelican", onProgress: e => seen.push(e.queuePosition) }), "HTML");
  await instance.complete({ ...options, bare: true });
  assert.deepEqual(seen, [2, 1, 0]);
  assert.deepEqual(kinds, ["pelican", undefined]);
});

test("只有排队久才显示预估，样本不足时不猜时间", () => {
  const instance = api();
  const queue = { position: 2, elapsed: 12, waitSeconds: 25, runSeconds: 35 };
  assert.equal(instance.queueMessage({ ...queue, elapsed: 9 }), "");
  assert.equal(instance.queueMessage({ ...queue, position: 0 }), "");
  assert.doesNotMatch(instance.queueMessage({ position: 3, elapsed: 10 }), /预计/);
  assert.match(instance.queueMessage(queue, { remaining: 4 }), /本次检测.*3 分钟/);
  assert.match(instance.queueMessage(queue, { testKind: "pelican" }), /作品.*1 分钟/);
});

test("排队后还原非流式接口的原始状态和正文", async () => {
  const data = JSON.stringify({error:{message:"fixture"}});
  const result = await api().queuedReply(response(sse({type:"queue",position:1,elapsed:20}) + envelope(data, true, 403)));
  assert.equal(result.status, 403);
  assert.equal(await result.text(), data);
});

test("本站排队失败独立标记，普通的上游 429 原样交给检测逻辑", async () => {
  const instance = api();
  await assert.rejects(instance.queuedReply(response(sse({type:"error",code:"site_queue",message:"排队超时"}))),
    { code: "site_queue" });
  const full = new Response("busy", {status:429, headers:{"X-ModelTool-Queue":"busy"}});
  await assert.rejects(instance.readReply(full, false), {code: "site_queue"});
  const normal = await instance.queuedReply(response(envelope("busy", true, 429)));
  assert.equal(normal.status, 429);
  const phases = [];
  await instance.queuedReply(response(sse({ type:"waiting" }) + sse({ type:"admitted" }) + envelope("{}")),
    { onAdmission: phase => phases.push(phase) });
  assert.deepEqual(phases, ["waiting", "admitted"]);
});

test("流式作品在结束前报告进度，逐字节接收不损坏中文和表情", async () => {
  const content = "<html>鹈鹕😀</html>", seen = [];
  const instance = api(async (_, request) => {
    const data = JSON.parse(request.body);
    assert.equal(data.payload.stream, true);
    assert.equal(data.streamResponse, true);
    return response(envelope(sse({ choices: [{ delta: { content } }] }) + "data: [DONE]\n\n"), true);
  });
  assert.equal(await instance.complete({ ...options, onProgress: ({ chars, content }) => seen.push([chars, content]) }), content);
  assert.equal(seen[0][1], content);
});

test("Anthropic SSE 与 JSON 兼容响应均能提取作品", async () => {
  const upstream = "event: content_block_delta\r\n" + sse({ type: "content_block_delta", delta: { type: "text_delta", text: "<html>作品</html>" } }) + sse({ type: "message_stop" });
  assert.equal(await api(async () => response(envelope(upstream))).complete({ ...options, baseUrl: "https://api.anthropic.com/v1/messages" }), "<html>作品</html>");
  assert.equal(await api(async () => response(envelope(JSON.stringify({ choices: [{ message: { content: "JSON作品" } }] })))).complete(options), "JSON作品");
});

test("上游未正常结束或本站流中断，拒绝将部分内容记成成功", async () => {
  const part = sse({ choices: [{ delta: { content: "<html>不完整" } }] });
  await assert.rejects(api(async () => response(envelope(part))).complete(options), /不完整/);
  await assert.rejects(api(async () => response(envelope(part, false))).complete(options), /连接已中断/);
});

test("502 给出可读提示，不自动重复调用", async () => {
  let calls = 0;
  await assert.rejects(api(async () => { calls++; return response(envelope("<!DOCTYPE html>Cloudflare", true, 502)); }).complete(options), /502.*上游/);
  assert.equal(calls, 1);
});

test("仅在明确拒绝 stream 参数后回退一次，保留长连接转发", async () => {
  let requests = 0;
  await assert.rejects(api(async () => {
    requests++;
    return response(envelope('{"error":{"message":"upstream rejected request"}}', true, 400));
  }).complete(options), /upstream rejected/);
  assert.equal(requests, 1);
  const sent = [];
  const result = await api(async (_, request) => {
    const data = JSON.parse(request.body); sent.push(data);
    return sent.length === 1 ? response(envelope('{"error":{"message":"stream is not supported"}}', true, 400)) : response(envelope('{"choices":[{"message":{"content":"fallback"}}]}'));
  }).complete(options);
  assert.equal(result, "fallback");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].payload.stream, undefined);
  assert.equal(sent[1].streamResponse, true);
});

test("后台缓冲 SSE 复用前台解析器，流中错误不暴露原始正文", async () => {
  const instance = api(async () => ({ status: 200, ok: true, text: async () => sse({ choices: [{ delta: { content: "backend" }, finish_reason: "stop" }] }) }));
  assert.equal(await instance.complete(options), "backend");
  await assert.rejects(api(async () => response(envelope(sse({ error: { message: "secret-upstream-error" } })))).complete(options), (error) => !error.message.includes("secret-upstream-error") && /报错/.test(error.message));
});

test("收到部分作品就更新进度，无需等待最终响应", async () => {
  let output, closed = false;
  const instance = api(async () => new Response(new ReadableStream({ start(controller) {
    output = controller;
    controller.enqueue(new TextEncoder().encode(envelope(sse({ choices: [{ delta: { content: "部分作品" } }] }), false)));
  } }), { headers: { "X-ModelTool-Stream": "1" } }));
  const result = await instance.complete({ ...options, onProgress: ({ content }) => {
    assert.equal(closed, false);
    assert.equal(content, "部分作品");
    output.enqueue(new TextEncoder().encode(sse({ type: "chunk", text: "data: [DONE]\n\n" }) + sse({ type: "end" })));
    output.close(); closed = true;
  } });
  assert.equal(result, "部分作品");
});

test("明确拒绝 temperature 才省略重试，同接口模型后续直接兼容且保留其他参数", async () => {
  const sent = [];
  const instance = api(async (_, request) => {
    const body = JSON.parse(request.body); sent.push(body.payload);
    return sent.length === 1
      ? new Response(JSON.stringify({error:{param:"temperature",message:"Unsupported parameter: 'temperature' is not supported with this model."}}), {status:400})
      : new Response(JSON.stringify({choices:[{message:{content:"OK"}}]}));
  });
  const opts = {...options,long:false};
  assert.equal(await instance.complete(opts), "OK");
  assert.equal(await instance.complete(opts), "OK");
  assert.equal(sent.length, 3);
  assert.equal(sent[0].temperature, 0);
  const expected = {...sent[0]}; delete expected.temperature;
  assert.deepEqual(sent[1], expected);
  assert.deepEqual(sent[2], expected);
  assert.equal(opts.long, false);
  assert.match(instance.temperatureNotice, /默认采样/);
});

test("temperature 拒绝重复出现只重试一次，无关错误不重试", async () => {
  for (const [status,message,expectedCalls] of [
    [400,"temperature is not supported",2], [422,"Unsupported parameter: temperature",2],
    [400,"temperature must be between 0 and 2",1], [400,"Unsupported model",1],
    [401,"temperature is not supported",1], [429,"temperature is not supported",1]
  ]) {
    let calls = 0;
    await assert.rejects(api(async () => {calls++; return new Response(JSON.stringify({error:{message}}),{status});}).complete({...options,long:false}));
    assert.equal(calls,expectedCalls,message);
  }
  let calls = 0;
  await assert.rejects(api(async () => {calls++; throw new Error("network");}).complete({...options,long:false}));
  assert.equal(calls,1);
});

test("温度兼容与已有流式参数回退组合使用且每项有界", async () => {
  const sent=[];
  const instance=api(async (_,request)=>{
    const payload=JSON.parse(request.body).payload; sent.push(payload);
    if ("temperature" in payload) return response(envelope('{"error":{"message":"temperature is not supported"}}',true,400));
    if (payload.stream) return response(envelope('{"error":{"message":"stream is not supported"}}',true,400));
    return response(envelope('{"choices":[{"message":{"content":"OK"}}]}'));
  });
  assert.equal(await instance.complete(options),"OK");
  assert.equal(sent.length,3);
  assert.equal(sent[0].temperature,0.4);
  assert.equal(sent[1].temperature,undefined);
  assert.equal(sent[1].stream,true);
  assert.equal(sent[2].stream,undefined);
  assert.equal(sent[2].reasoning_effort,"low");
});

test("作品兼容新输出上限与温度限制，两种报错顺序都保留原始请求和预算", async () => {
  for (const order of [["max_tokens","temperature"],["temperature","max_tokens"]]) {
    const sent=[];
    const instance=api(async (_,request)=>{
      const payload=JSON.parse(request.body).payload; sent.push(payload);
      const field=order[sent.length-1];
      if (field) return response(envelope(JSON.stringify({error:{param:field,message:field+" is not supported"}}),true,400));
      return response(envelope('{"choices":[{"message":{"content":"<html>作品</html>"}}]}'));
    });
    assert.equal(await instance.complete(options),"<html>作品</html>");
    assert.equal(sent.length,3);
    assert.equal(sent[0].max_tokens,8192);
    assert.equal(sent[0].temperature,0.4);
    assert.equal(sent[2].max_tokens,undefined);
    assert.equal(sent[2].max_completion_tokens,8192);
    assert.equal(sent[2].temperature,undefined);
    assert.equal(sent[2].reasoning_effort,"low");
    assert.equal(sent[2].stream,true);
    await instance.complete(options);
    assert.deepEqual(sent[3],sent[2]);
  }
});

test("上限兼容只针对明确拒绝旧字段，禁止循环切换或改写 Anthropic 请求", async () => {
  for (const [status,error,count] of [
    [400,{param:"max_tokens",message:"max_tokens must be >= 64"},1],
    [400,{param:"max_completion_tokens",message:"Unsupported max_completion_tokens, use max_tokens"},1],
    [400,{param:"model",message:"Unsupported model max_tokens"},1],
    [401,{message:"max_tokens is not supported"},1],
    [429,{message:"max_tokens is not supported"},1],
    [422,{param:"max_tokens",message:"Unsupported parameter max_tokens"},2]
  ]) {
    const sent=[];
    const instance=api(async (_,request)=>{sent.push(JSON.parse(request.body).payload);return new Response(JSON.stringify({error}),{status});});
    await assert.rejects(instance.complete({...options,long:false}));
    assert.equal(sent.length,count);
    assert.equal(sent[0].max_tokens,256);
    if (count===2) assert.equal(sent[1].max_completion_tokens,256);
  }
  let calls=0;
  await assert.rejects(api(async ()=>{calls++;return new Response('{"error":{"param":"max_tokens","message":"max_tokens is not supported"}}',{status:400});}).complete({...options,long:false,baseUrl:"https://api.anthropic.com/v1/messages"}));
  assert.equal(calls,1);
});
