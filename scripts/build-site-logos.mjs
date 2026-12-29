// 암호 관리의 사이트 로고를 만든다(#6567) — public/site-logos/<이름>.svg 와 apps/builtin/passwords/ui/site-names.ts.
//  원준 2026-12-28 «유명한 웹사이트 한 200개 정도는 너가 로고 가져와라 · 그거 아니면 파비콘 쓰자». 표에 없는 사이트는 그 사이트의 파비콘이 나온다(site-icon.ts).
//  로고는 손으로 그리지 않고 아래 두 공개 모음에서 원본 경로를 그대로 가져온다. 새로 더하려면 SITES 에 한 줄 적고 다시 돌린다:
//    mkdir /tmp/logos && cd /tmp/logos && npm i --ignore-scripts simple-icons@16.42.0 @iconify-json/logos@1.2.21
//    node scripts/build-site-logos.mjs /tmp/logos
//  두 묶음은 만들 때만 쓴다(저장소의 의존성으로 두지 않는다).
//   · SVG Logos(@iconify-json/logos · gilbarbara/logos) — CC0-1.0. 여러 색 마크. 흰 바탕 가운데에 놓는다.
//   · simple-icons — CC0-1.0. 한 색 마크. 그 데이터의 브랜드색을 바탕에 칠하고 마크를 흰색(밝은 바탕이면 검정)으로 얹는다.
//  로고의 상표권은 각 회사에 있다. 여기 쓰임은 «그 서비스를 가리키는» 지시적 사용이다.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const from = process.argv[2];
if (!from) { console.error("쓰는 법: node scripts/build-site-logos.mjs <두 묶음을 받아 둔 폴더>"); process.exit(1); }
const req = createRequire(path.join(path.resolve(from), "x.js"));
const si = req("simple-icons");
const logos = req("@iconify-json/logos/icons.json");
const siBySlug = new Map(Object.values(si).filter((x) => x?.slug).map((x) => [x.slug, x]));

//  로고 | 화면 이름 | 도메인(여럿이면 쉼표 — 한 사이트로 묶이고 첫 도메인이 그 열쇠다). 로고: l:이름 = SVG Logos, 그 밖은 simple-icons 의 slug. 뒤에 @바탕색@마크색 을 붙이면 그 색을 쓴다.
//   !바탕색 = 마크가 이미 네모를 꽉 채운 그림이다(Y Combinator · 트렐로). 줄여 넣으면 네모가 겹치니 브랜드색 그대로 꽉 채운다.
const SITES = `
l:google-icon|구글|google.com
l:google-gmail|지메일|gmail.com
youtube|유튜브|youtube.com
naver|네이버|naver.com
kakaotalk!#3b1e1e|카카오|kakao.com
line|라인|line.me
instagram@ig|인스타그램|instagram.com
facebook|페이스북|facebook.com
threads|스레드|threads.net,threads.com
x|X|x.com,twitter.com
tiktok|틱톡|tiktok.com
l:linkedin-icon!#0A66C2|링크드인|linkedin.com
pinterest|핀터레스트|pinterest.com
reddit|레딧|reddit.com
snapchat|스냅챗|snapchat.com
discord|디스코드|discord.com
telegram|텔레그램|telegram.org
whatsapp|왓츠앱|whatsapp.com
wechat|위챗|wechat.com
messenger|메신저|messenger.com
signal|시그널|signal.org
bluesky|블루스카이|bsky.app
mastodon|마스토돈|mastodon.social
tumblr|텀블러|tumblr.com
quora|쿼라|quora.com
l:medium-icon|미디엄|medium.com
substack|서브스택|substack.com
apple|애플|apple.com
icloud|아이클라우드|icloud.com
l:microsoft-icon|마이크로소프트|microsoft.com,live.com,microsoftonline.com,office.com
l:microsoft-azure|애저|azure.com
l:aws|아마존 웹 서비스|aws.amazon.com,amazonaws.com
netflix@#141414@#E50914|넷플릭스|netflix.com
spotify|스포티파이|spotify.com
twitch|트위치|twitch.tv
soundcloud|사운드클라우드|soundcloud.com
vimeo|비메오|vimeo.com
l:github-icon|깃허브|github.com
gitlab@#fff@#FC6D26|깃랩|gitlab.com
bitbucket|비트버킷|bitbucket.org
npm!#fff|npm|npmjs.com
docker|도커|docker.com
vercel|버셀|vercel.com
l:netlify-icon|네틀리파이|netlify.com
l:cloudflare-icon|클라우드플레어|cloudflare.com
digitalocean|디지털오션|digitalocean.com
l:heroku-icon|헤로쿠|heroku.com
l:supabase-icon|수파베이스|supabase.com
l:mongodb-icon|몽고DB|mongodb.com
planetscale|플래닛스케일|planetscale.com
neon|네온|neon.tech,neon.com
railway|레일웨이|railway.com,railway.app
render|렌더|render.com
l:fly-icon|Fly.io|fly.io
sentry|센트리|sentry.io
datadog|데이터독|datadoghq.com
l:grafana|그라파나|grafana.com
newrelic|뉴렐릭|newrelic.com
postman|포스트맨|postman.com
stackoverflow|스택오버플로|stackoverflow.com
circleci|서클CI|circleci.com
jetbrains|젯브레인|jetbrains.com
replit|리플릿|replit.com
l:codepen-icon|코드펜|codepen.io
codesandbox|코드샌드박스|codesandbox.io
l:hugging-face-icon|허깅페이스|huggingface.co
kaggle|캐글|kaggle.com
l:openai-icon|OpenAI|openai.com,chatgpt.com
anthropic|앤트로픽|anthropic.com
claude|클로드|claude.ai,claude.com
perplexity|퍼플렉시티|perplexity.ai
l:mistral-ai-icon|미스트랄|mistral.ai
cursor|커서|cursor.com
elevenlabs|일레븐랩스|elevenlabs.io
replicate|리플리케이트|replicate.com
ollama|올라마|ollama.com
l:notion-icon|노션|notion.so,notion.com
l:slack-icon|슬랙|slack.com
l:figma|피그마|figma.com
linear|리니어|linear.app
asana|아사나|asana.com
trello!#fff|트렐로|trello.com
atlassian|아틀라시안|atlassian.com,atlassian.net
l:monday-icon|먼데이|monday.com
clickup|클릭업|clickup.com
l:airtable|에어테이블|airtable.com
miro|미로|miro.com
dropbox|드롭박스|dropbox.com
box|박스|box.com
evernote|에버노트|evernote.com
todoist!#fff|투두이스트|todoist.com
obsidian|옵시디언|obsidian.md
zoom|줌|zoom.us,zoom.com
loom|룸|loom.com
calendly|캘린들리|calendly.com
typeform|타입폼|typeform.com
webex|웹엑스|webex.com
l:adobe-icon|어도비|adobe.com
sketch|스케치|sketch.com
framer|프레이머|framer.com
webflow|웹플로우|webflow.com
wix|윅스|wix.com
squarespace|스퀘어스페이스|squarespace.com
wordpress|워드프레스|wordpress.com,wordpress.org
shopify|쇼피파이|shopify.com
woocommerce|우커머스|woocommerce.com
ghost|고스트|ghost.org
behance|비핸스|behance.net
dribbble|드리블|dribbble.com
unsplash|언스플래시|unsplash.com
pexels!#fff|펙셀스|pexels.com
flickr|플리커|flickr.com
stripe|스트라이프|stripe.com
paypal|페이팔|paypal.com
wise|와이즈|wise.com
revolut|레볼루트|revolut.com
visa|비자|visa.com
l:mastercard|마스터카드|mastercard.com
americanexpress|아메리칸 익스프레스|americanexpress.com
coinbase|코인베이스|coinbase.com
binance|바이낸스|binance.com
quickbooks|퀵북스|quickbooks.com,intuit.com
xero|제로|xero.com
hubspot|허브스팟|hubspot.com
l:salesforce|세일즈포스|salesforce.com
zendesk|젠데스크|zendesk.com
intercom|인터콤|intercom.com
mailchimp|메일침프|mailchimp.com
l:sendgrid-icon|센드그리드|sendgrid.com
l:segment-icon|세그먼트|segment.com
mixpanel|믹스패널|mixpanel.com
l:amplitude-icon|앰플리튜드|amplitude.com
hotjar|핫자|hotjar.com
posthog|포스트호그|posthog.com
algolia|알골리아|algolia.com
l:twilio-icon|트윌리오|twilio.com
zapier!#fff|재피어|zapier.com
make|메이크|make.com
n8n|n8n|n8n.io
ifttt|IFTTT|ifttt.com
airbnb|에어비앤비|airbnb.com,airbnb.co.kr
bookingdotcom!#fff|부킹닷컴|booking.com
expedia|익스피디아|expedia.com
tripadvisor|트립어드바이저|tripadvisor.com
uber|우버|uber.com
lyft|리프트|lyft.com
doordash|도어대시|doordash.com
ebay|이베이|ebay.com
etsy|엣시|etsy.com
aliexpress|알리익스프레스|aliexpress.com
alibabadotcom|알리바바|alibaba.com
target|타깃|target.com
ikea|이케아|ikea.com
nike|나이키|nike.com
adidas|아디다스|adidas.com
samsung|삼성|samsung.com
lg|LG|lg.com,lge.com
sony|소니|sony.com
hyundai|현대자동차|hyundai.com
kia|기아|kia.com
tesla|테슬라|tesla.com
nvidia|엔비디아|nvidia.com
intel|인텔|intel.com
amd|AMD|amd.com
dell|델|dell.com
hp|HP|hp.com
lenovo|레노버|lenovo.com
steam|스팀|steampowered.com,steamcommunity.com
epicgames|에픽게임즈|epicgames.com
playstation|플레이스테이션|playstation.com
roblox|로블록스|roblox.com
ea|EA|ea.com
ubisoft|유비소프트|ubisoft.com
riotgames|라이엇 게임즈|riotgames.com
battledotnet|배틀넷|battle.net
unity|유니티|unity.com
unrealengine|언리얼 엔진|unrealengine.com
wikipedia|위키백과|wikipedia.org
internetarchive|인터넷 아카이브|archive.org
newyorktimes|뉴욕타임스|nytimes.com
cnn|CNN|cnn.com
theguardian|가디언|theguardian.com
coursera|코세라|coursera.org
udemy|유데미|udemy.com
duolingo|듀오링고|duolingo.com
khanacademy|칸아카데미|khanacademy.org
researchgate|리서치게이트|researchgate.net
orcid|ORCID|orcid.org
zotero|조테로|zotero.org
arxiv|아카이브|arxiv.org
proton|프로톤|proton.me
1password|1Password|1password.com
bitwarden|비트워든|bitwarden.com
lastpass|라스트패스|lastpass.com
dashlane|대시레인|dashlane.com
nordvpn|NordVPN|nordvpn.com
expressvpn|ExpressVPN|expressvpn.com
okta|옥타|okta.com
auth0|Auth0|auth0.com
ycombinator!#fff|Y Combinator|ycombinator.com
producthunt|프로덕트 헌트|producthunt.com
crunchbase!#fff|크런치베이스|crunchbase.com
wellfound|웰파운드|wellfound.com
indeed|인디드|indeed.com
glassdoor|글래스도어|glassdoor.com
upwork|업워크|upwork.com
fiverr|파이버|fiverr.com
godaddy|고대디|godaddy.com
namecheap|네임칩|namecheap.com
hostinger|호스팅어|hostinger.com
porkbun|포크번|porkbun.com
cloudinary|클라우디너리|cloudinary.com
starbucks|스타벅스|starbucks.com,starbucks.co.kr
mcdonalds|맥도날드|mcdonalds.com
patreon|패트리온|patreon.com
buymeacoffee|바이미어커피|buymeacoffee.com
kofi|코파이|ko-fi.com
kickstarter|킥스타터|kickstarter.com
gumroad|검로드|gumroad.com
deepl|딥엘|deepl.com
grammarly|그래머리|grammarly.com
duckduckgo|덕덕고|duckduckgo.com
brave|브레이브|brave.com
mozilla|모질라|mozilla.org
baidu|바이두|baidu.com
bilibili|빌리빌리|bilibili.com
sinaweibo|웨이보|weibo.com
taobao|타오바오|taobao.com
tripdotcom|트립닷컴|trip.com
dhl|DHL|dhl.com
fedex|페덱스|fedex.com
ups|UPS|ups.com
gitbook|깃북|gitbook.com
readme|ReadMe|readme.com
l:eventbrite-icon|이벤트브라이트|eventbrite.com
meetup|밋업|meetup.com
strava|스트라바|strava.com
fitbit|핏빗|fitbit.com
goodreads|굿리즈|goodreads.com
letterboxd|레터박스드|letterboxd.com
imdb|IMDb|imdb.com
hbomax|HBO 맥스|hbomax.com,max.com
crunchyroll|크런치롤|crunchyroll.com
`.trim().split("\n").map((l) => { const [logo, name, domains] = l.split("|"); return { logo, name, domains: domains.split(",") }; });

/** 이름만 있고 로고는 파비콘을 쓰는 곳 — 두 모음에 로고가 없다. */
const NAME_ONLY = { "daum.net": "다음", "coupang.com": "쿠팡", "toss.im": "토스", "cafe24.com": "카페24", "hometax.go.kr": "홈택스", "gov.kr": "정부24", "amazon.com": "아마존", "nintendo.com": "닌텐도", "canva.com": "캔바", "yahoo.com": "야후", "baemin.com": "배달의민족", "11st.co.kr": "11번가", "gmarket.co.kr": "지마켓", "kbstar.com": "KB국민은행", "shinhan.com": "신한은행", "wooribank.com": "우리은행", "ibk.co.kr": "IBK기업은행", "kebhana.com": "하나은행", "tistory.com": "티스토리", "wanted.co.kr": "원티드", "saramin.co.kr": "사람인", "jobkorea.co.kr": "잡코리아" };

const lum = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const IG = '<defs><linearGradient id="g" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#feda75"/><stop offset=".25" stop-color="#fa7e1e"/><stop offset=".52" stop-color="#d62976"/><stop offset=".78" stop-color="#962fbf"/><stop offset="1" stop-color="#4f5bd5"/></linearGradient></defs>';
/** 48칸 네모 하나 — 바탕까지 그려 넣는다(화면은 모서리만 둥글린다). */
function tile(spec) {
  const [mark, full] = spec.split("!");
  const [slug, bg0, fg0] = mark.split("@");
  if (slug.startsWith("l:")) {
    const i = logos.icons[slug.slice(2)];
    if (!i) return null;
    const w = i.width || logos.width, h = i.height || logos.height, k = (full ? 40 : 28) / Math.max(w, h);   // 네모째 그려진 마크는 바탕을 같은 색으로 깔고 조금 크게(글자가 뚫려 있어 그 밑만 희게 받친다)
    if (/<script|href="(?!#)|on\w+=/i.test(i.body)) throw new Error(`${slug}: 바깥을 부르거나 스크립트가 든 그림`);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="${full || "#fff"}" d="M0 0h48v48H0z"/>${full ? '<path fill="#fff" d="M6 6h36v36H6z"/>' : ""}<g transform="translate(${+(24 - (w * k) / 2).toFixed(3)} ${+(24 - (h * k) / 2).toFixed(3)}) scale(${+k.toFixed(5)})">${i.body}</g></svg>`;
  }
  const i = siBySlug.get(slug) || siBySlug.get(slug.replace(/[^a-z0-9]/g, ""));
  if (!i) return null;
  if (full) return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="${full}" d="M0 0h48v48H0z"/><path fill="#${i.hex}" transform="scale(2)" d="${i.path}"/></svg>`;
  const bg = bg0 && bg0 !== "ig" ? bg0 : `#${i.hex}`;
  const fg = fg0 || (bg0 !== "ig" && lum(bg) > 0.55 ? "#191919" : "#fff");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48">${bg0 === "ig" ? IG : ""}<path fill="${bg0 === "ig" ? "url(#g)" : bg}" d="M0 0h48v48H0z"/><path fill="${fg}" transform="translate(10.8 10.8) scale(1.1)" d="${i.path}"/></svg>`;
}

const out = path.join(ROOT, "public/site-logos");
rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const rows = []; const missing = [];
for (const s of SITES) {
  const svg = tile(s.logo);
  const file = svg ? s.logo.split(/[@!]/)[0].replace(/^l:/, "").replace(/-icon$/, "").replace(/[^a-z0-9-]/g, "") : "";
  if (svg) writeFileSync(path.join(out, `${file}.svg`), svg + "\n"); else missing.push(s.logo);
  for (const d of s.domains) rows.push([d, s.name, file, d === s.domains[0] ? null : s.domains[0]]);
}
for (const [d, n] of Object.entries(NAME_ONLY)) rows.push([d, n, ""]);
const dup = rows.map((r) => r[0]).filter((d, i, a) => a.indexOf(d) !== i);
if (dup.length) throw new Error(`두 번 적은 도메인: ${dup}`);
writeFileSync(path.join(out, "README.md"), `# 사이트 로고

암호 관리의 목록이 쓰는 로고입니다. \`scripts/build-site-logos.mjs\` 가 만들었습니다. 손으로 고치지 않습니다.

- 출처: SVG Logos(@iconify-json/logos ${JSON.parse(readFileSync(req.resolve("@iconify-json/logos/package.json"), "utf8")).version}), simple-icons(${JSON.parse(readFileSync(path.join(path.resolve(from), "node_modules/simple-icons/package.json"), "utf8")).version}). 둘 다 CC0-1.0 입니다.
- 로고의 상표권은 각 회사에 있습니다. 여기서는 그 서비스를 가리키는 데만 씁니다.
`);
//  같은 표를 데스크톱 앱도 쓴다(저장 창의 이름 · 로고 — desktop/main/vault-site.mjs). 로고와 한 폴더에 두어 앱에 함께 담긴다(desktop/package.json build.files).
writeFileSync(path.join(out, "names.json"), `{\n${rows.map(([d, n, f, k]) => `${JSON.stringify(d)}: ${JSON.stringify([n, f, ...(k ? [k] : [])])}`).join(",\n")}\n}\n`);
writeFileSync(path.join(ROOT, "apps/builtin/passwords/ui/site-names.ts"), `// scripts/build-site-logos.mjs 가 만든 파일 — 손으로 고치지 않는다. 도메인 → [화면 이름, 로고 파일(public/site-logos/<이름>.svg · 빈 글자면 파비콘), 같은 서비스의 대표 도메인(있을 때만)].
export const SITE_NAMES: Readonly<Record<string, readonly [string, string, string?]>> = {
${rows.map(([d, n, f, k]) => `  ${JSON.stringify(d)}: [${[n, f, ...(k ? [k] : [])].map((x) => JSON.stringify(x)).join(", ")}],`).join("\n")}
};
`);
console.log(`로고 ${new Set(rows.map((r) => r[2]).filter(Boolean)).size}개 · 도메인 ${rows.length}개 · 모음에 없음(파비콘): ${missing.join(", ") || "없음"}`);
