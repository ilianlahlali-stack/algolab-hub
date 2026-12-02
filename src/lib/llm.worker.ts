/** Le modèle tourne dans ce Web Worker : la page reste fluide pendant le calcul (WebGPU). */
import { WebWorkerMLCEngineHandler } from "@mlc-ai/web-llm";

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg: MessageEvent) => handler.onmessage(msg);
