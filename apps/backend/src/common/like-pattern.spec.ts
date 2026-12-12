import { likePattern } from './like-pattern.js';

describe('likePattern', () => {
  it('finds the text anywhere', () => {
    expect(likePattern('olena')).toBe('%olena%');
  });

  it('makes wildcards and the escape character match themselves', () => {
    expect(likePattern('50%_off\\')).toBe('%50\\%\\_off\\\\%');
  });
});
