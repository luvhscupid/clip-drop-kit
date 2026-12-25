// An answer that says no. The code is for the page, which has the words for it.
export class Refusal extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
