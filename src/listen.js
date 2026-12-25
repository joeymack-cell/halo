// Open mic hears everything. This decides whether a sentence was meant for the assistant,
// by adding up evidence for and against. Nothing here leaves the PC.
//
// judge(text, state, cfg) -> { addressed, text, score, reasons }
//   state: { running, confirmPending, msSinceInteraction, msSinceAssistantSpoke, assistantAskedQuestion,
//            msSinceAction, panelFocused, msSincePanelTouched, drawingsVisible }

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LEAD = "(?:(?:ok(?:ay)?|alright|all right|now|and|then|so|also|next|please|just|hey|um+|uh+|well)[,\\s]+)*";

const VERBS = 'put|lay out|organi[sz]e|tidy|clean up|arrange|take away|take down|take off|bring|leave|keep|load|message|email|post|open|close|click|double[- ]click|right[- ]click|tap|press|hit|type|write|enter|scroll|drag|drop|move|select|highlight|copy|paste|cut|delete|remove|erase|save|undo|redo|search|find|look up|look for|google|go to|go back|go forward|navigate|switch|show|hide|minimi[sz]e|maximi[sz]e|resize|snap|launch|start|run|quit|exit|kill|play|pause|resume|skip|mute|unmute|turn|set|change|adjust|rename|create|make|add|insert|new|draw|circle|point|mark|underline|read|summari[sz]e|explain|describe|translate|zoom|refresh|reload|download|upload|install|uninstall|update|check|fix|help|continue|keep going|try again|retry|clear|send|reply|forward|fill|sort|filter|tell me|give me|take a|take me|pull up|bring up|walk me|teach me|remind me|log ?in|sign ?in|log ?out|sign ?out|book|order|buy|schedule|cancel|stop|wait|hold on|never ?mind|expand|collapse|pin|unpin|bookmark|share|export|import|print|convert|compare|count|list|calculate|format|replace|attach|record|screenshot|lock|restart|shut ?down|connect|disconnect|enable|disable|toggle|focus|dismiss|accept|decline|approve|submit';

const RX = {
  command: new RegExp(`^${LEAD}(?:please\\s+)?(?:go ahead and\\s+)?(?:${VERBS})\\b`, 'i'),
  request: new RegExp(`^${LEAD}(?:(?:can|could|would|will|won't|couldn't) you|i (?:need|want) you to|i'd like you to|i need (?:help|to)|i want to|let'?s|do me a favou?r|would you mind|you (?:need to|should|can)|go ahead)\\b`, 'i'),
  screenQuestion: new RegExp(`^${LEAD}(?:where(?:'s| is| are| do| did| can)|how (?:do|can|would|should|did) (?:i|you|we)|how (?:to|come)|what(?:'s| is| are| does| did| do) (?:this|that|these|those|it|the|my|on)|what am i looking at|what happened|why (?:is|isn'?t|won'?t|can'?t|doesn'?t|did|didn'?t|does|are|aren'?t)|which (?:one|button|tab|file|setting|option)|is (?:this|that|there|it)|are (?:these|those|there)|does (?:this|that|it)|do (?:i|you|we) (?:need|have|click|press))\\b`, 'i'),
  correction: new RegExp(`^${LEAD}(?:no|not that|not there|the other|wrong|i meant|i said|actually|instead|again|one more time|go back|undo that|that'?s (?:not|wrong|right|it|good|perfect|better)|perfect|good|nice|great|yes|yeah|yep|nope|a (?:little|bit) (?:more|less|higher|lower|left|right|up|down)|more|less|higher|lower|bigger|smaller|faster|slower|up|down|left|right)\\b`, 'i'),
  askingIt: new RegExp(`^${LEAD}(?:(?:question|quick question)[,:\\s]+)?(?:are|were|do|did|have|can|could|will|would) you\\b|^${LEAD}what (?:can|do|did|are|were|would) you\\b`, 'i'),
  stop: /^(?:stop|cancel|wait|hold on|pause|never ?mind|that'?s enough|quit it|abort)\b/i,
  yesNo: /^(?:yes|yeah|yep|yup|sure|ok(?:ay)?|go ahead|do it|approved?|confirm|no|nope|don'?t|cancel|deny|never ?mind)\b/i,
  deictic: /\b(?:this|that|these|those|the) (?:window|tab|page|site|button|icon|menu|link|file|folder|app|program|video|image|picture|email|message|text|field|box|cell|row|column|line|error|popup|pop-up|dialog|setting|option|document|doc|sheet|slide|chart|thing here|one here)\b|\b(?:on|in) (?:my|the|this) (?:screen|desktop|taskbar|browser|window|page|monitor|display)\b|\b(?:over here|right here|up here|down here|in the corner|top (?:left|right)|bottom (?:left|right))\b/i,
  secondPerson: /\b(?:you|your|you're|you've|yourself)\b/i,
  computerWords: /\b(?:chrome|edge|firefox|browser|tab|window|desktop|taskbar|start menu|file|folder|explorer|download|downloads|document|spreadsheet|excel|word|powerpoint|notepad|settings|control panel|volume|brightness|wifi|bluetooth|email|gmail|outlook|inbox|youtube|google|spotify|discord|slack|steam|obs|clipboard|screenshot|cursor|mouse|keyboard|shortcut|url|link|website|web ?page|app|program|install|password|login|account|search bar|address bar|terminal|code|vs ?code|photoshop|premiere|blender|unreal|zoom|teams|calendar|pdf|zip|usb|drive|recycle bin|notification|pop-?up|dialog|menu|button|icon|toolbar|sidebar|scroll ?bar|fullscreen|full screen)\b/i,
  // Signs the sentence is for someone else, or is not a request at all.
  otherPerson: /^(?:hey |yo |hi |oh |ok(?:ay)? |so |no |listen )?(?:mom|mum|dad|babe|baby|honey|hun|bro|bruh|dude|man|guys|y'?all|chat|everyone|everybody|sir|ma'?am|buddy|kiddo|sweetie|alexa|siri|cortana|google|chat ?gpt|gemini|copilot)\b/i,
  backchannel: /^(?:yeah|yep|yup|uh huh|mm+ ?hm+|right|true|exactly|totally|i know|i see|got it|gotcha|cool|nice|wow|oh|ah|hm+|huh|lol|haha+|ha|what|really|seriously|no way|for real|oh my god|omg|damn|shit|fuck|jesus|ugh|oops|whoa|ok(?:ay)?|sure|fine|thanks|thank you|sorry|bye|hello|hi|hey)[.!?,\s]*$/i,
  narration: /\b(?:he|she|they|him|her|them) (?:said|was|were|is|are|did|had|has|told|asked|went|thinks?|wants?)\b|\b(?:i was|i went|i told|i said to|we were|we went|yesterday|last (?:night|week|year)|the other day|back when)\b/i,
  phone: /^(?:hello\??|hi,? (?:this is|it'?s)|yeah,? (?:i'?m|we'?re)|i'?ll call you|talk to you later|call you back|love you)\b/i,
  selfTalk: /^(?:let me|let'?s see|i think|i guess|i wonder|i don'?t know|i'?m (?:gonna|going to|just)|maybe i|should i|where did i|what was i|why did i|hm+|okay so i)\b/i,
  dictation: /^(?:dear|hi|hello|to whom)\b.*,/i,
};

function wakePattern(cfg) {
  const names = [cfg.name, ...(cfg.wakeWords || [])].filter(Boolean)
    .map((n) => n.trim().split('').map(esc).join('[\\s-]?'));
  return new RegExp(`(?:hey|ok|okay|yo|hi)?[\\s,]*\\b(?:${names.join('|')})\\b[\\s,.!?:]*`, 'i');
}
const customList = (list) => (list && list.length ? new RegExp(`\\b(?:${list.map(esc).join('|')})\\b`, 'i') : null);

function judge(raw, state, cfg) {
  const text = String(raw || '').trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  const reasons = [];
  let score = 0;
  const add = (n, why) => { score += n; reasons.push(`${n > 0 ? '+' : ''}${n} ${why}`); };
  const done = (addressed, out = text) => ({ addressed, text: out, score: Math.round(score * 10) / 10, reasons });

  // --- decisive ---
  const wake = wakePattern(cfg);
  // The name counts when it is used to call it: at the start or end of a sentence, or after "hey".
  // Mentioning it ("open up Claude", "that Halo project") is not calling it.
  const nm = [cfg.name, ...(cfg.wakeWords || [])].filter(Boolean).map((n) => n.trim().split('').map(esc).join('[\\s-]?')).join('|');
  const called = new RegExp(`(?:^|[.!?…]\\s+)(?:(?:hey|ok|okay|yo|hi|so|and|alright|all right|um+|uh+)[,\\s]+)*(?:${nm})\\b|\\b(?:hey|ok|okay|yo|hi)[,\\s]+(?:${nm})\\b|[,\\s](?:${nm})[.!?…]*$`, 'i');
  if (called.test(text)) {
    add(10, 'said its name');
    const stripped = text.replace(new RegExp('^' + wake.source, 'i'), '').replace(new RegExp(wake.source + '$', 'i'), '').trim();
    return done(true, stripped || text);
  }
  if (state.confirmPending && RX.yesNo.test(text)) { add(10, 'answering a confirmation'); return done(true); }
  if (state.running && RX.stop.test(text)) { add(10, 'stop word while it is working'); return done(true); }
  const ignore = customList(cfg.ignoreWords);
  if (ignore && ignore.test(text)) { add(-10, 'contains an ignore word'); return done(false); }

  // --- what the sentence looks like ---
  // People often lead in with a reaction ("Sweet. Can you draw a boat?"), so look at each sentence.
  const sentences = text.split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter(Boolean);
  const any = (rx, min = 1) => sentences.some((s) => rx.test(s) && s.split(/\s+/).length >= min);
  // The ask is often not the first thing said ("On the MACD where it's crossing, I want you to circle…"),
  // so also look at each clause, and for a direct "can you / I want you to" anywhere.
  const reported = /\b(?:he|she|they|someone|somebody|mom|dad|bro) (?:said|says|told|asked|was like|goes)\b/i.test(text);
  const clauses = text.split(/[,;:]\s+|(?<=[.!?…])\s+|\s+(?:and then|and|so|then|but|because)\s+/i).map((c) => c.trim()).filter(Boolean);
  const anyClause = (rx, min = 1) => clauses.some((c) => rx.test(c) && c.split(/\s+/).length >= min);
  const grounded = RX.deictic.test(text) || RX.computerWords.test(text) || state.msSinceInteraction < 90000 || state.drawingsVisible;
  const directAsk = /\b(?:(?:can|could|would|will) you|i(?:'d| would) like you to|i (?:want|need) you to|i (?:wanted|was asking) you to)\b/i.test(text) && !RX.otherPerson.test(text);
  const isCommand = any(RX.command, 2) || (!reported && grounded && anyClause(RX.command, 3));
  const isRequest = any(RX.request) || any(RX.askingIt) || (!reported && (directAsk || anyClause(RX.askingIt)));
  const isQuestion = any(RX.screenQuestion);
  const recent = state.msSinceInteraction < (cfg.followUpSeconds || 20) * 1000;
  const answering0 = state.assistantAskedQuestion && state.msSinceAssistantSpoke < 45000;
  // Talking ABOUT it ("I could prompt it to open Claude") is not talking TO it.
  // "you know?" and "right?" are habits of speech, not questions and not "you".
  const plain = text.replace(/[,\s]*\b(?:you know(?: what i mean)?|you see|i mean|right|huh|eh|yeah)\b[\s?!.]*$/i, '').replace(/\byou know\b/gi, '');
  const aboutIt = /\b(?:prompt|tell|ask|get|have|make|let) (?:it|him|her|the (?:ai|bot|assistant|thing))\b|\b(?:it|he|she) (?:can|could|will|would|should|just|is able to)\b/i.test(text) && !RX.secondPerson.test(plain);
  // The shape that makes speech count as said to it: an instruction, a request, a question about the
  // screen, a reaction to what it just did, an answer to its question, or a question during a conversation with it.
  let form = '';
  if (isCommand) form = 'instruction';
  else if (isRequest) form = 'request';
  else if (isQuestion) form = 'screen question';
  else if (RX.correction.test(text) && state.msSinceAction < 60000 && words <= 8 && !RX.narration.test(text) && !RX.otherPerson.test(text)) form = 'reaction to what it did';
  else if (answering0 && words <= 25) form = 'answer to its question';
  else if (/\?\s*$/.test(plain) && recent) form = 'question during a conversation with it';
  if (aboutIt && form !== 'answer to its question') form = '';
  if (cfg.commandsNeedNoWakeWord !== false) {
    if (isCommand) add(3, 'starts like an instruction');
    if (isRequest) add(3, 'phrased as a request');
    if (isQuestion) add(2.5, 'question about how or where');
  }
  if (RX.deictic.test(text)) add(1.5, 'points at something on screen');
  if (RX.computerWords.test(text)) add(1, 'computer vocabulary');
  if (RX.secondPerson.test(text) && !RX.otherPerson.test(text)) add(0.5, 'says "you"');
  if (/\?\s*$/.test(text)) add(0.5, 'is a question');
  const always = customList(cfg.alwaysWords);
  if (always && always.test(text)) add(3, 'contains one of your trigger words');

  // --- the moment it was said ---
  const since = state.msSinceInteraction;
  const window = (cfg.followUpSeconds || 20) * 1000;
  if (since < window) add(2.5, 'right after talking with it');
  else if (since < window * 3) add(1, 'shortly after talking with it');
  if (state.assistantAskedQuestion && state.msSinceAssistantSpoke < 45000) add(3, 'it just asked you a question');
  if (RX.correction.test(text) && state.msSinceAction < 60000) add(2.5, 'reacts to what it just did');
  if (state.running) add(1, 'it is working right now');
  if (state.panelFocused) add(2, 'its bar is focused');
  else if (state.msSincePanelTouched < 15000) add(1, 'you just used its bar');
  if (state.drawingsVisible) add(0.5, 'its drawings are on screen');

  // --- evidence against ---
  if (RX.otherPerson.test(text)) add(-4, 'addressed to someone else');
  const answering = state.assistantAskedQuestion && state.msSinceAssistantSpoke < 45000;
  if (RX.backchannel.test(text) && !answering) add(-3, 'filler or reaction');
  if (RX.phone.test(text)) add(-3, 'sounds like a call');
  if (RX.narration.test(text)) add(-1.5, 'telling a story');
  if (RX.selfTalk.test(text) && !isCommand && !isRequest) add(-1.5, 'thinking out loud');
  if (RX.dictation.test(text)) add(-1, 'sounds like dictation');
  if (words === 1 && !isCommand) add(-1.5, 'single word');
  // Requests now arrive whole, however many pauses they had, so length alone counts for little.
  if (words > 40 && !isCommand && !isRequest) add(-1.5, 'long, with no request in it');
  if (words > 90) add(-1, 'very long');
  if (state.mediaLikely) add(-1, 'audio is playing');

  // Enough evidence AND the right shape. Chatter, thinking out loud and talk with other people have
  // no such shape, however soon after a request they come.
  const always2 = always && always.test(text);
  if (!form && !always2) { reasons.push('not an instruction, request or question for it'); return { ...done(false), form: '' }; }
  return { ...done(score >= (cfg.openMicThreshold ?? 3)), form };
}

module.exports = { judge, RX };
