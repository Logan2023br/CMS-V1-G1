/**************************************************************************
 * SLACK ROUTE — derive {channel, thread_ts, member_id} from Crisp notes
 ***************************************************************************/

// Crisp's Slack integration auto-posts a note containing the permalink of the
// conversation's mirror thread, e.g.
//   "Slack: https://workspace.slack.com/archives/C0123/p1780629232311489"
// The 16 digits after "p" are <10-digit seconds><6-digit micros> → thread_ts.
const SLACK_LINK_RE =
  /https?:\/\/[a-z0-9.\-]+\.slack\.com\/archives\/([A-Z0-9]+)\/p(\d{10})(\d{6})\b/;

function parseSlackThreadLink(
  content: string
): { channel: string; threadTs: string } | null {
  const m = content.match(SLACK_LINK_RE);
  if (!m) return null;
  return { channel: m[1], threadTs: `${m[2]}.${m[3]}` };
}

export { parseSlackThreadLink };
