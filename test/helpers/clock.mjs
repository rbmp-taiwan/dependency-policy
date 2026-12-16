// 以 node --import 載入，把行程看到的今天往後移，用來模擬幾週後的重掃。gate 本身沒有覆寫日期的方法。
const offset = Number(process.env.TEST_CLOCK_OFFSET_DAYS) * 86_400_000;
const RealDate = Date;

globalThis.Date = class extends RealDate {
  constructor(...args) {
    if (args.length > 0) super(...args);
    else super(RealDate.now() + offset);
  }

  static now() {
    return RealDate.now() + offset;
  }
};
