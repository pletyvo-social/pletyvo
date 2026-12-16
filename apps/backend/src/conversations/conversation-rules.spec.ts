import {
  receiveDecision,
  sendDecision,
  stateFor,
} from './conversation-rules.js';

describe('stateFor', () => {
  const opener = 'actor-a';
  const other = 'actor-b';
  const conversation = (acceptedAt: Date | null, declinedAt: Date | null) => ({
    acceptedAt,
    declinedAt,
    openedByActorId: opener,
  });
  const now = new Date();

  it('accepted for both once it is accepted', () => {
    expect(stateFor(conversation(now, null), opener)).toBe('accepted');
    expect(stateFor(conversation(now, null), other)).toBe('accepted');
  });

  it('a waiting request: sent for who opened it, received for the other', () => {
    expect(stateFor(conversation(null, null), opener)).toBe('request_sent');
    expect(stateFor(conversation(null, null), other)).toBe('request_received');
  });

  it('a declined request still looks sent to who opened it: they are not told', () => {
    expect(stateFor(conversation(null, now), opener)).toBe('request_sent');
    expect(stateFor(conversation(null, now), other)).toBe('declined');
  });
});

describe('sendDecision', () => {
  const base = {
    accepted: false,
    declined: false,
    senderOpened: true,
    senderBlockedOther: false,
    otherBlockedSender: false,
    senderMessageCount: 0,
    senderDeliveredCount: 0,
    hasAttachments: false,
  };
  const delivered = {
    allow: true,
    delivered: true,
    accepts: false,
    raisesRequest: false,
  };

  it('refuses someone who blocked the other, whatever else holds', () => {
    for (const more of [{}, { accepted: true }, { senderOpened: false }])
      expect(
        sendDecision({ ...base, ...more, senderBlockedOther: true }),
      ).toEqual({ allow: false, reason: 'blocked_by_sender' });
  });

  it('accepted: delivered, with files too, however many were sent', () => {
    expect(
      sendDecision({
        ...base,
        accepted: true,
        senderMessageCount: 500,
        senderDeliveredCount: 500,
        hasAttachments: true,
      }),
    ).toEqual(delivered);
  });

  it('accepted, and the other blocked the sender: kept, not delivered, not told', () => {
    expect(
      sendDecision({ ...base, accepted: true, otherBlockedSender: true }),
    ).toEqual({ ...delivered, delivered: false });
  });

  it('answering a request accepts it', () => {
    expect(sendDecision({ ...base, senderOpened: false })).toEqual({
      ...delivered,
      accepts: true,
    });
  });

  it('writing first to someone whose request was declined accepts it', () => {
    expect(
      sendDecision({ ...base, senderOpened: false, declined: true }),
    ).toEqual({ ...delivered, accepts: true });
  });

  it('answering someone who blocked the sender meanwhile: accepted, not delivered', () => {
    expect(
      sendDecision({ ...base, senderOpened: false, otherBlockedSender: true }),
    ).toEqual({ ...delivered, accepts: true, delivered: false });
  });

  it('a request`s first message raises it', () => {
    expect(sendDecision(base)).toEqual({ ...delivered, raisesRequest: true });
  });

  it('its later messages are delivered without raising it again', () => {
    expect(
      sendDecision({ ...base, senderMessageCount: 4, senderDeliveredCount: 4 }),
    ).toEqual(delivered);
  });

  it('stops at 5 messages while the request waits', () => {
    expect(
      sendDecision({ ...base, senderMessageCount: 5, senderDeliveredCount: 5 }),
    ).toEqual({ allow: false, reason: 'request_limit' });
    // What was not delivered counts too: the sender is not told the difference.
    expect(
      sendDecision({ ...base, declined: true, senderMessageCount: 5 }),
    ).toEqual({ allow: false, reason: 'request_limit' });
  });

  it('takes no files while the request waits', () => {
    expect(sendDecision({ ...base, hasAttachments: true })).toEqual({
      allow: false,
      reason: 'request_no_files',
    });
  });

  it('after a decline: allowed, not delivered, raises nothing', () => {
    expect(
      sendDecision({
        ...base,
        declined: true,
        senderMessageCount: 2,
        senderDeliveredCount: 0,
      }),
    ).toEqual({ ...delivered, delivered: false });
  });

  it('a request to someone who blocked the sender: allowed, not delivered', () => {
    expect(sendDecision({ ...base, otherBlockedSender: true })).toEqual({
      ...delivered,
      delivered: false,
    });
  });

  it('raises the request with the first message that gets through', () => {
    // Two were sent while blocked; the block is gone now.
    expect(
      sendDecision({ ...base, senderMessageCount: 2, senderDeliveredCount: 0 }),
    ).toEqual({ ...delivered, raisesRequest: true });
  });
});

describe('receiveDecision', () => {
  const base = {
    exists: true,
    accepted: false,
    declined: false,
    senderOpened: true,
    recipientBlockedSender: false,
    senderMessageCount: 0,
    hasAttachments: false,
  };

  it('drops everything from someone the recipient blocked', () => {
    for (const more of [{}, { accepted: true }, { exists: false }])
      expect(
        receiveDecision({ ...base, ...more, recipientBlockedSender: true }),
      ).toBe('drop');
  });

  it('stores the first message of a conversation that is not here yet', () => {
    expect(receiveDecision({ ...base, exists: false })).toBe('store');
    // `accepted` then says they are friends.
    expect(
      receiveDecision({
        ...base,
        exists: false,
        accepted: true,
        hasAttachments: true,
      }),
    ).toBe('store');
  });

  it('a stranger`s first message with files opens nothing', () => {
    expect(
      receiveDecision({ ...base, exists: false, hasAttachments: true }),
    ).toBe('drop');
  });

  it('stores in an accepted conversation, files and all', () => {
    expect(
      receiveDecision({
        ...base,
        accepted: true,
        senderMessageCount: 500,
        hasAttachments: true,
      }),
    ).toBe('store');
  });

  it('an answer to a request the recipient opened accepts it', () => {
    expect(receiveDecision({ ...base, senderOpened: false })).toBe(
      'store_and_accept',
    );
    expect(
      receiveDecision({ ...base, senderOpened: false, hasAttachments: true }),
    ).toBe('store_and_accept');
  });

  it('drops what comes for a request the recipient declined', () => {
    expect(receiveDecision({ ...base, declined: true })).toBe('drop');
  });

  it('keeps a waiting request`s first 5 messages, and none with files', () => {
    expect(receiveDecision({ ...base, senderMessageCount: 4 })).toBe('store');
    expect(receiveDecision({ ...base, senderMessageCount: 5 })).toBe('drop');
    expect(receiveDecision({ ...base, hasAttachments: true })).toBe('drop');
  });
});
