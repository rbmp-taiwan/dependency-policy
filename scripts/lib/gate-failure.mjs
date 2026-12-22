/**
 * 預期中的失敗：gate 擋下並印出訊息，不印 stack。
 * problems 是一段原因，或多段原因的陣列；message 是各段以換行接起來的內容。
 */
export class GateFailure extends Error {
  constructor(problems) {
    const list = [problems].flat();
    super(list.join('\n'));
    this.problems = list;
  }
}
