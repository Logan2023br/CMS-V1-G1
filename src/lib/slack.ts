/**************************************************************************
 * SLACK WEB API CLIENT — post an additional-request comment into a thread
 ***************************************************************************/

// NOTE: a leading "@BBBot" mention is still TBD with the user (Phase 2). For now
// the message tags only the resolved TS, which is the confirmed requirement.
function buildAdditionalRequestText(memberId: string, summaryEn: string): string {
  return `<@${memberId}>\nThe customer wants to ask more questions: ${summaryEn}`;
}

export { buildAdditionalRequestText };
