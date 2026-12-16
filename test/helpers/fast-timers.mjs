// 以 node --import 載入，讓 10 秒以上的等待變成 5 秒，用來測試正式的逾時。不能更短，忙碌的機器上替身要一兩秒才會啟動。gate 本身縮短逾時後就不能繞過。
const { setTimeout: realSetTimeout } = globalThis;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);
const shorten = (ms) => (ms >= 10_000 ? 5000 : ms);

globalThis.setTimeout = (callback, ms, ...args) => realSetTimeout(callback, shorten(ms), ...args);
AbortSignal.timeout = (ms) => realTimeout(shorten(ms));
