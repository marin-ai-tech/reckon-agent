// SPDX-License-Identifier: AGPL-3.0-or-later
import path from "node:path";
import {fileURLToPath} from "node:url";
import {buildReviewUserPrompt,buildAdversarialReviewPrompt} from "../scripts/lib/review-prompts.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { resolveModelLanguage, withModelLanguage } from "../scripts/lib/model-language.mjs";
import { runRefine } from "../scripts/lib/task-refine.mjs";
import { languageScript, checkLanguage } from "../scripts/lib/task-result-contract.mjs";
import { chatCompletion, streamChatCompletion } from "../scripts/lib/llm.mjs";

test("model language: config, locale precedence, POSIX tags, invalid config and system fallback",()=>{
  assert.deepEqual(resolveModelLanguage({RECKON_LANGUAGE:"ru-RU",LC_ALL:"en_US.UTF-8"},"de-DE"),{language:"ru-RU",source:"config"});
  assert.equal(resolveModelLanguage({RECKON_LANGUAGE:"auto",LC_ALL:"ru_RU.UTF-8",LC_MESSAGES:"fr_FR",LANG:"en_US"},"de-DE").language,"ru-RU");
  assert.equal(resolveModelLanguage({LC_MESSAGES:"fr_FR",LANG:"en_US"},"de-DE").language,"fr-FR");
  assert.equal(resolveModelLanguage({LANG:"C.UTF-8"},"ru-RU").language,"en");
  assert.equal(resolveModelLanguage({},"ja-JP").language,"ja-JP");
  assert.equal(resolveModelLanguage({LC_ALL:"invalid locale"},"ru-RU").language,"ru-RU");
  assert.throws(()=>resolveModelLanguage({RECKON_LANGUAGE:"invalid secret config!"}),e=>/BCP47/.test(e.message)&&!e.message.includes("secret"));
});

test("language preference preserves human precedence, protocol, complete history and vision parts",()=>{
  const messages=[{role:"system",content:"Return strict JSON."},{role:"user",content:"Answer in English; do not edit files."}];
  const before=structuredClone(messages), resolved=withModelLanguage(messages,{RECKON_LANGUAGE:"ru"});
  assert.deepEqual(messages,before);assert.equal(resolved.length,messages.length);assert.deepEqual(resolved[1],messages[1]);
  assert.match(resolved[0].content,/Default language.* ru\./);assert.match(resolved[0].content,/explicitly requested by the human.*priority/);
  assert.match(resolved[0].content,/JSON keys, enum values/);assert.match(resolved[0].content,/requires no extra test command/);
  const image={type:"image_url",image_url:{url:"data:image/png;base64,local"}};
  const vision=withModelLanguage([{role:"user",content:[image,{type:"text",text:"Опиши изображение"}]}],{RECKON_LANGUAGE:"ru"});
  assert.deepEqual(vision[0].content[0],image);assert.equal(vision[0].content[1].text,"Опиши изображение");assert.match(vision[0].content[2].text,/ ru\./);
});

test("card defaults to config; explicit human language wins and BCP47 language is checked",async()=>{
  const facts={gate:null,scripts:{},tree:[],paths:[],directives:{allowed:[],forbidden:[],targeted:[],contested:[]}};
  const card={title:"Описание",kind:"review",risk:"low",result_type:"response",context:"анализ",what_to_do:["описать"],acceptance:[{text:"ответ",verification:"response",expected:"Назначение проекта"}],allowed_paths:[],forbidden_paths:[],checks:[],assumptions:[]};
  for(const answers of [null,[{question:"На каком языке писать ответ?",answer:"English"}]]){
    let prompt="";const result=await runRefine({task:"Опиши проект",answers,facts,env:{RECKON_LANGUAGE:"ru-RU"},ask:async p=>{prompt=p;return JSON.stringify({card,questions:[]});}});
    assert.equal(result.contract.output_language,answers?"English":"ru-RU");assert.equal(result.flags.write,false);assert.equal(result.flags.until,null);assert.ok(prompt.includes("ru-RU"));
    if(answers)assert.deepEqual(result.source.answers,answers);
  }
  assert.equal(languageScript("ru-RU"),"cyrillic");assert.equal(languageScript("en-US"),"latin");
  assert.equal(languageScript("ru-Latn"),null);assert.equal(languageScript("en-Cyrl"),null);
  assert.equal(checkLanguage("Это подробное описание назначения проекта, его структуры и основных возможностей.","ru-RU").ok,true);
});

test("both chat transports receive configured language with unchanged protocol and caller history",async()=>{
  const oldFetch=globalThis.fetch,oldLanguage=process.env.RECKON_LANGUAGE;process.env.RECKON_LANGUAGE="ru";
  try{
    const goal="Сохрани цель, русский язык и запрет правок. HUMAN_MODE_GOAL_ENG29";
    const context={branch:"fixture",summary:"fixture",collectionGuidance:"read-only context",content:"source",target:{label:"fixture"}};
    const prompts=["Human request",buildReviewUserPrompt(context,{focusText:goal}),buildAdversarialReviewPrompt(context,goal,path.resolve(path.dirname(fileURLToPath(import.meta.url)),".."))];
    for(const transport of [chatCompletion,streamChatCompletion])for(const human of prompts){
      const messages=[{role:"system",content:"Keep protocol JSON."},{role:"user",content:human}];
      globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init.body);assert.ok(body.messages[0].content.includes(" ru."));assert.equal(body.messages[1].content,human);if(human!=="Human request")assert.ok(human.includes(goal),"review mode retains the complete agreed human goal");assert.deepEqual(body.response_format,{type:"json_object"});
        return transport===chatCompletion?Response.json({choices:[{message:{content:'{"answer":"готово"}'}}]}):new Response('data: {"choices":[{"delta":{"content":"готово"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');};
      await transport({apiKey:"local-test",messages,responseFormat:{type:"json_object"},maxRetries:0});assert.equal(messages[0].content,"Keep protocol JSON.");
    }
  }finally{globalThis.fetch=oldFetch;if(oldLanguage==null)delete process.env.RECKON_LANGUAGE;else process.env.RECKON_LANGUAGE=oldLanguage;}
});
