// Mail language detection: script ranges + Latin stopword voting.
//
// The mail banner must only appear when the opened message is confidently in
// a language other than the target. These checks pin that contract: script
// languages are decisive, Latin languages need a stopword margin, and short
// or stopword-free text stays unknown (no banner) instead of guessing.
//
// Run: node tests/mail-lang-detect-test.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'mail', 'lang-detect.js'), 'utf8');

let pass = 0;
let fail = 0;
function check(name, condition, detail) {
    if (condition) {
        pass++;
        console.log('  ok  ' + name);
    } else {
        fail++;
        console.log('FAIL  ' + name);
        if (detail !== undefined) console.log('      ' + JSON.stringify(detail));
    }
}

const context = vm.createContext({ console });
vm.runInContext(source, context);
const detect = context.LctMailLangDetect;
check('module is exported', !!detect && typeof detect.detectLanguage === 'function'
    && typeof detect.needsBanner === 'function');

// --- Script languages -------------------------------------------------------
const ja = 'こんにちは、ご連絡ありがとうございます。明日の会議の資料をお送りいたしますので、ご確認をお願いいたします。';
const jaResult = detect.detectLanguage(ja);
check('Japanese (kana) is detected', jaResult.language === 'ja' && jaResult.confidence >= 0.55, jaResult);

const ko = '안녕하세요, 연락 주셔서 감사합니다. 내일 회의 자료를 보내드리니 확인 부탁드립니다.';
check('Korean (Hangul) is detected', detect.detectLanguage(ko).language === 'ko');

const zh = '您好，感谢您的来信。明天的会议资料我会随后发送，请您确认。';
check('Chinese (Han) is detected', detect.detectLanguage(zh).language === 'zh');

const ru = 'Здравствуйте, спасибо за ваше письмо. Материалы к завтрашнему совещанию я отправлю отдельно, пожалуйста, проверьте.';
check('Russian (Cyrillic) is detected', detect.detectLanguage(ru).language === 'ru');

// --- Latin stopword voting --------------------------------------------------
const en = 'Hello, thank you for your message. Please find the report attached, and let us know when you have reviewed it.';
const enResult = detect.detectLanguage(en);
check('English is detected', enResult.language === 'en' && enResult.confidence >= 0.55, enResult);

const de = 'Guten Tag, vielen Dank für Ihre Nachricht. Bitte finden Sie den Bericht im Anhang und lassen Sie uns wissen, wenn Sie ihn geprüft haben.';
check('German is detected', detect.detectLanguage(de).language === 'de');

const es = 'Hola, gracias por tu mensaje. Por favor encuentra el informe adjunto y avísanos cuando lo hayas revisado.';
check('Spanish is detected', detect.detectLanguage(es).language === 'es');

const fr = 'Bonjour, merci pour votre message. Veuillez trouver le rapport ci-joint et dites-nous quand vous l\'aurez examiné.';
check('French is detected', detect.detectLanguage(fr).language === 'fr');

// --- Unknown stays unknown --------------------------------------------------
check('empty text is unknown', detect.detectLanguage('').language === null);
check('whitespace is unknown', detect.detectLanguage('   ').language === null);
check('very short text is unknown', detect.detectLanguage('OK').language === null);
check('stopword-free identifiers are unknown',
    detect.detectLanguage('XJ-4021 QPRT-8842 ZXQ-1190 VWK-5520').language === null);
check('a lone greeting without margin stays unknown',
    detect.detectLanguage('Hello there, regards').language === null);

// --- needsBanner gate -------------------------------------------------------
check('banner fires for ja message with en target', detect.needsBanner(ja, 'en') === true);
check('no banner when detected equals target', detect.needsBanner(ja, 'ja') === false);
check('no banner when detected equals regional target', detect.needsBanner(en, 'en-US') === false);
check('banner fires for en message with ja target', detect.needsBanner(en, 'ja') === true);
check('no banner for unknown text', detect.needsBanner('XJ-4021 QPRT-8842 ZXQ-1190', 'en') === false);
check('no banner without a target', detect.needsBanner(en, '') === false);
check('no banner for null text', detect.needsBanner(null, 'en') === false);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
