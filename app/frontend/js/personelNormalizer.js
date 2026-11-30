// =========================================================
// PAMSIMAS STUDIO - KBBI/EYD V PERSONNEL TITLE NORMALIZER
// =========================================================

const TITLE_RULES = [
  [/\bProf(?:esor|\.)?\b/gi, 'Prof.'],
  [/\bdrg\b\.?(?!\w)/gi, 'drg.'],
  [/\bIr\b\.?(?!\w)/gi, 'Ir.'],
  [/\bDrs\b\.?(?!\w)/gi, 'Drs.'],
  [/\bDra\b\.?(?!\w)/gi, 'Dra.'],
  [/\bK\.?H\b\.?(?=\s+[A-Za-z])/gi, 'K.H.'],
  [/\bHj\b\.?(?=\s+[A-Za-z])/gi, 'Hj.'],
  [/^\s*h\.?(?=\s+[A-Za-z])/gi, 'H.'],
  [/\bH\.(?=\s+[A-Za-z])/g, 'H.'],
  [/\bUst\b\.?(?=\s+[A-Za-z])/gi, 'Ust.'],
  [/\bRm\b\.?(?=\s+[A-Za-z])/gi, 'Rm.'],
  [/\bPdt\b\.?(?=\s+[A-Za-z])/gi, 'Pdt.'],
  [/\bA\.?Md\.?Kom\b\.?/gi, 'A.Md.Kom.'],
  [/\bA\.?Md\.?Keb\b\.?/gi, 'A.Md.Keb.'],
  [/\bA\.?Md\.?Kep\b\.?/gi, 'A.Md.Kep.'],
  [/\bA\.?Md\.?Kes\b\.?/gi, 'A.Md.Kes.'],
  [/\bA\.?Md\.?Par\b\.?/gi, 'A.Md.Par.'],
  [/\bA\.?Md\.?Log\b\.?/gi, 'A.Md.Log.'],
  [/\bA\.?Md\.?Ak\b\.?/gi, 'A.Md.Ak.'],
  [/\bA\.?Md\.?T\b\.?/gi, 'A.Md.T.'],
  [/\bA\.?Md\.?P\b\.?/gi, 'A.Md.P.'],
  [/\bA\.?Md\b\.?/gi, 'A.Md.'],
  [/\bA\.?Ma\b\.?(?!\w)/gi, 'A.Ma.'],
  [/\bA\.?P\b\.?(?!\w)/gi, 'A.P.'],
  [/\bS\.?Tr\.?Kom\b\.?/gi, 'S.Tr.Kom.'],
  [/\bS\.?Tr\.?Sos\b\.?/gi, 'S.Tr.Sos.'],
  [/\bS\.?Tr\.?Kes\b\.?/gi, 'S.Tr.Kes.'],
  [/\bS\.?Tr\.?Keb\b\.?/gi, 'S.Tr.Keb.'],
  [/\bS\.?Tr\.?Kep\b\.?/gi, 'S.Tr.Kep.'],
  [/\bS\.?Tr\.?Par\b\.?/gi, 'S.Tr.Par.'],
  [/\bS\.?Tr\.?Ak\b\.?/gi, 'S.Tr.Ak.'],
  [/\bS\.?Tr\.?T\b\.?/gi, 'S.Tr.T.'],
  [/\bS\.?Tr\.?P\b\.?/gi, 'S.Tr.P.'],
  [/\bS\.?Pd\.?I\b\.?/gi, 'S.Pd.I.'],
  [/\bS\.?H\.?I\b\.?/gi, 'S.H.I.'],
  [/\bS\.?E\.?I\b\.?/gi, 'S.E.I.'],
  [/\bS\.?Sos\.?I\b\.?/gi, 'S.Sos.I.'],
  [/\bS\.?Kom\.?I\b\.?/gi, 'S.Kom.I.'],
  [/\bS\.?I\.?Kom\b\.?/gi, 'S.I.Kom.'],
  [/\bS\.?K\.?M\b\.?/gi, 'S.K.M.'],
  [/\bS\.?A\.?P\b\.?/gi, 'S.A.P.'],
  [/\bS\.?I\.?P\b\.?/gi, 'S.I.P.'],
  [/\bS\.?Ars\b\.?/gi, 'S.Ars.'],
  [/\bS\.?Ked\b\.?/gi, 'S.Ked.'],
  [/\bS\.?Farm\b\.?/gi, 'S.Farm.'],
  [/\bS\.?Stat\b\.?/gi, 'S.Stat.'],
  [/\bS\.?Kom\b\.?/gi, 'S.Kom.'],
  [/\bS\.?Sos\b\.?/gi, 'S.Sos.'],
  [/\bS\.?Psi\b\.?/gi, 'S.Psi.'],
  [/\bS\.?Mat\b\.?/gi, 'S.Mat.'],
  [/\bS\.?Hum\b\.?/gi, 'S.Hum.'],
  [/\bS\.?Fil\b\.?/gi, 'S.Fil.'],
  [/\bS\.?Keb\b\.?/gi, 'S.Keb.'],
  [/\bS\.?Kep\b\.?/gi, 'S.Kep.'],
  [/\bS\.?Kel\b\.?/gi, 'S.Kel.'],
  [/\bS\.?Hut\b\.?/gi, 'S.Hut.'],
  [/\bS\.?Pwk\b\.?/gi, 'S.Pwk.'],
  [/\bS\.?Geo\b\.?/gi, 'S.Geo.'],
  [/\bS\.?Bio\b\.?/gi, 'S.Bio.'],
  [/\bS\.?Ant\b\.?/gi, 'S.Ant.'],
  [/\bS\.?Par\b\.?/gi, 'S.Par.'],
  [/\bS\.?Gz\b\.?/gi, 'S.Gz.'],
  [/\bS\.?Pt\b\.?/gi, 'S.Pt.'],
  [/\bS\.?Pd\b\.?/gi, 'S.Pd.'],
  [/\bS\.?Si\b\.?/gi, 'S.Si.'],
  [/\bS\.?Sn\b\.?/gi, 'S.Sn.'],
  [/\bS\.?Ag\b\.?/gi, 'S.Ag.'],
  [/\bS\.?Th\b\.?/gi, 'S.Th.'],
  [/\bS\.?Pi\b\.?/gi, 'S.Pi.'],
  [/\bS\.?Or\b\.?/gi, 'S.Or.'],
  [/\bS\.?Ab\b\.?/gi, 'S.Ab.'],
  [/\bS\.?Mn\b\.?/gi, 'S.Mn.'],
  [/\bS\.?Ds\b\.?/gi, 'S.Ds.'],
  [/\bS\.?T\b\.?(?!\w)/gi, 'S.T.'],
  [/\bS\.?E\b\.?(?!\w)/gi, 'S.E.'],
  [/\bS\.?H\b\.?(?!\w)/gi, 'S.H.'],
  [/\bS\.?P\b\.?(?!\w)/gi, 'S.P.'],
  [/\bS\.?S\b\.?(?!\w)/gi, 'S.S.'],
  [/\bM\.?Pd\.?I\b\.?/gi, 'M.Pd.I.'],
  [/\bM\.?H\.?I\b\.?/gi, 'M.H.I.'],
  [/\bM\.?E\.?I\b\.?/gi, 'M.E.I.'],
  [/\bM\.?I\.?Kom\b\.?/gi, 'M.I.Kom.'],
  [/\bM\.?K\.?M\b\.?/gi, 'M.K.M.'],
  [/\bM\.?A\.?P\b\.?/gi, 'M.A.P.'],
  [/\bM\.?I\.?P\b\.?/gi, 'M.I.P.'],
  [/\bM\.?P\.?H\b\.?/gi, 'M.P.H.'],
  [/\bM\.?M\.?R\b\.?/gi, 'M.M.R.'],
  [/\bM\.?Ars\b\.?/gi, 'M.Ars.'],
  [/\bM\.?Ked\b\.?/gi, 'M.Ked.'],
  [/\bM\.?Kes\b\.?/gi, 'M.Kes.'],
  [/\bM\.?Kom\b\.?/gi, 'M.Kom.'],
  [/\bM\.?Sos\b\.?/gi, 'M.Sos.'],
  [/\bM\.?Psi\b\.?/gi, 'M.Psi.'],
  [/\bM\.?Eng\b\.?/gi, 'M.Eng.'],
  [/\bM\.?Fil\b\.?/gi, 'M.Fil.'],
  [/\bM\.?Hum\b\.?/gi, 'M.Hum.'],
  [/\bM\.?Stat\b\.?/gi, 'M.Stat.'],
  [/\bM\.?Farm\b\.?/gi, 'M.Farm.'],
  [/\bM\.?Kep\b\.?/gi, 'M.Kep.'],
  [/\bM\.?Keb\b\.?/gi, 'M.Keb.'],
  [/\bM\.?Pwk\b\.?/gi, 'M.Pwk.'],
  [/\bM\.?Par\b\.?/gi, 'M.Par.'],
  [/\bM\.?Han\b\.?/gi, 'M.Han.'],
  [/\bM\.?Pt\b\.?/gi, 'M.Pt.'],
  [/\bM\.?Pd\b\.?/gi, 'M.Pd.'],
  [/\bM\.?Si\b\.?/gi, 'M.Si.'],
  [/\bM\.?Ak\b\.?/gi, 'M.Ak.'],
  [/\bM\.?Sc\b\.?/gi, 'M.Sc.'],
  [/\bM\.?Ag\b\.?/gi, 'M.Ag.'],
  [/\bM\.?Th\b\.?/gi, 'M.Th.'],
  [/\bM\.?Sn\b\.?/gi, 'M.Sn.'],
  [/\bM\.?Ds\b\.?/gi, 'M.Ds.'],
  [/\bM\.?Kn\b\.?/gi, 'M.Kn.'],
  [/\bMBA\b\.?/gi, 'M.B.A.'],
  [/\bM\.?B\.?A\b\.?/gi, 'M.B.A.'],
  [/\bM\.?M\b\.?(?!\w)/gi, 'M.M.'],
  [/\bM\.?T\b\.?(?!\w)/gi, 'M.T.'],
  [/\bM\.?E\b\.?(?!\w)/gi, 'M.E.'],
  [/\bM\.?H\b\.?(?!\w)/gi, 'M.H.'],
  [/\bM\.?P\b\.?(?!\w)/gi, 'M.P.'],
  [/\bPh\.?D\b\.?/gi, 'Ph.D.'],
  [/\bEd\.?D\b\.?/gi, 'Ed.D.'],
  [/\bD\.?Sc\b\.?/gi, 'D.Sc.'],
  [/\bI\.?A\.?I\b\.?/gi, 'I.A.I.'],
  [/\bSp\.?PD\b\.?/gi, 'Sp.PD.'],
  [/\bSp\.?OG\b\.?/gi, 'Sp.OG.'],
  [/\bSp\.?A\b\.?(?!\w)/gi, 'Sp.A.'],
  [/\bApt\b\.?(?!\w)/gi, 'Apt.'],
  [/\bBdn\b\.?(?!\w)/gi, 'Bdn.'],
  [/\bCPA\b\.?/gi, 'CPA.'],
  [/\bIPM\b\.?/gi, 'IPM.'],
  [/\bIPU\b\.?/gi, 'IPU.'],
  [/\bIPP\b\.?/gi, 'IPP.'],
  [/\bNs\b\.?(?!\w)/gi, 'Ns.'],
  [/\bAk\b\.?(?!\w)/gi, 'Ak.'],
  [/\bCA\b\.?(?!\w)/gi, 'CA.'],
  [/\bAr\b\.?(?!\w)/gi, 'Ar.']
];

const BACK_TITLES = [
  'S\\.Pd\\.I\\.', 'S\\.H\\.I\\.', 'S\\.E\\.I\\.', 'S\\.Sos\\.I\\.', 'S\\.Kom\\.I\\.',
  'M\\.Pd\\.I\\.', 'M\\.H\\.I\\.', 'M\\.E\\.I\\.',
  'S\\.I\\.Kom\\.', 'M\\.I\\.Kom\\.', 'S\\.K\\.M\\.', 'M\\.K\\.M\\.',
  'S\\.A\\.P\\.', 'M\\.A\\.P\\.', 'S\\.I\\.P\\.', 'M\\.I\\.P\\.',
  'S\\.Ars\\.', 'M\\.Ars\\.', 'S\\.Kom\\.', 'M\\.Kom\\.',
  'S\\.Ked\\.', 'M\\.Ked\\.', 'S\\.Farm\\.', 'M\\.Farm\\.',
  'S\\.Gz\\.', 'S\\.Stat\\.', 'M\\.Stat\\.', 'S\\.Pt\\.', 'M\\.Pt\\.',
  'S\\.Pd\\.', 'M\\.Pd\\.', 'S\\.Si\\.', 'M\\.Si\\.',
  'S\\.Sos\\.', 'M\\.Sos\\.', 'S\\.Psi\\.', 'M\\.Psi\\.',
  'S\\.Sn\\.', 'M\\.Sn\\.', 'S\\.Mat\\.', 'S\\.Hum\\.', 'M\\.Hum\\.',
  'S\\.Ag\\.', 'M\\.Ag\\.', 'S\\.Th\\.', 'M\\.Th\\.', 'S\\.Fil\\.', 'M\\.Fil\\.',
  'S\\.Keb\\.', 'M\\.Keb\\.', 'S\\.Kep\\.', 'M\\.Kep\\.',
  'S\\.Kel\\.', 'S\\.Pi\\.', 'S\\.Hut\\.', 'S\\.Pwk\\.', 'M\\.Pwk\\.',
  'S\\.Geo\\.', 'S\\.Bio\\.', 'S\\.Ant\\.', 'S\\.Or\\.',
  'S\\.Par\\.', 'M\\.Par\\.', 'S\\.Ab\\.', 'S\\.Mn\\.', 'S\\.Ds\\.', 'M\\.Ds\\.',
  'S\\.T\\.', 'M\\.T\\.', 'S\\.E\\.', 'M\\.E\\.', 'S\\.H\\.', 'M\\.H\\.',
  'S\\.P\\.', 'M\\.P\\.', 'S\\.S\\.', 'M\\.Ak\\.', 'M\\.M\\.', 'M\\.Kes\\.',
  'M\\.Sc\\.', 'M\\.Eng\\.', 'M\\.B\\.A\\.', 'M\\.P\\.H\\.', 'M\\.M\\.R\\.', 'M\\.Kn\\.', 'M\\.Han\\.',
  'A\\.Md\\.Kom\\.', 'A\\.Md\\.T\\.', 'A\\.Md\\.Ak\\.', 'A\\.Md\\.Keb\\.', 'A\\.Md\\.Kep\\.',
  'A\\.Md\\.Kes\\.', 'A\\.Md\\.Par\\.', 'A\\.Md\\.Log\\.', 'A\\.Md\\.P\\.', 'A\\.Md\\.',
  'A\\.P\\.', 'A\\.Ma\\.',
  'S\\.Tr\\.T\\.', 'S\\.Tr\\.Kom\\.', 'S\\.Tr\\.Sos\\.', 'S\\.Tr\\.Ak\\.',
  'S\\.Tr\\.Kes\\.', 'S\\.Tr\\.Keb\\.', 'S\\.Tr\\.Kep\\.', 'S\\.Tr\\.Par\\.', 'S\\.Tr\\.P\\.',
  'Ph\\.D\\.', 'Ed\\.D\\.', 'D\\.Sc\\.',
  'Apt\\.', 'Ns\\.', 'Bdn\\.', 'Ak\\.', 'CA\\.', 'CPA\\.',
  'IPM\\.', 'IPU\\.', 'IPP\\.', 'Ar\\.', 'I\\.A\\.I\\.',
  'Sp\\.A\\.', 'Sp\\.PD\\.', 'Sp\\.OG\\.'
];

const BACK_PATTERN = new RegExp('([^,])\\s+(' + BACK_TITLES.join('|') + ')', 'g');
const FRONT_TITLES = new Set([
  'Ir.', 'Dr.', 'dr.', 'drg.', 'Drs.', 'Dra.', 'Prof.',
  'H.', 'Hj.', 'K.H.', 'Ust.', 'Rm.', 'Pdt.', 'F.X.'
]);
const LOWERCASE_PARTICLES = new Set(['bin', 'binti', 'ibn', 'van', 'von', 'de', 'da', 'di', 'la']);

export function normalizePersonelTitle(name) {
  if (!name) return '';
  let raw = String(name).trim();
  raw = raw.replace(/^\d+[\.\)]\s*/, '').trim();
  raw = raw.replace(/\.{2,}/g, '.').replace(/[ \t]{2,}/g, ' ');
  if (!raw) return '';

  raw = raw.replace(/\bFX\b\.?/gi, 'F.X.');
  raw = raw.replace(/\bdr\b\.?(?!\w)/g, 'dr.');
  raw = raw.replace(/\b(?:Dr|DR)\b\.?(?!\w)/g, 'Dr.');

  for (const [pat, rep] of TITLE_RULES) {
    raw = raw.replace(pat, rep);
  }
  raw = raw.replace(/\bProf\.\s+dr\./g, 'Prof. Dr.');
  raw = raw.replace(/\b(Prof\.|Dr\.|Ir\.|Drs\.|Dra\.)\s+h\.?(?=\s+[A-Za-z])/gi, '$1 H.');

  raw = raw.replace(/\s*,\s*/g, ', ');
  for (let i = 0; i < 4; i++) {
    const nextRaw = raw.replace(BACK_PATTERN, '$1, $2');
    if (nextRaw === raw) break;
    raw = nextRaw;
  }
  raw = raw.replace(/(?:,\s*)+/g, ', ');

  const parts = raw.split(', ');
  const namePart = parts[0].trim();
  const titleParts = parts.slice(1).map(p => p.trim()).filter(Boolean);

  const cleanWord = (w, idx) => {
    if (FRONT_TITLES.has(w)) return w;
    if (/^[A-Za-z](?:\.[A-Za-z])*\.?$/.test(w) && w.includes('.')) {
      return w.endsWith('.') ? w.toUpperCase() : w.toUpperCase() + '.';
    }
    if (w.toUpperCase() === 'FX') return 'F.X.';
    if (idx > 0 && LOWERCASE_PARTICLES.has(w.toLowerCase())) return w.toLowerCase();
    if (w.includes('-')) {
      return w.split('-').map(seg => seg ? seg.charAt(0).toUpperCase() + seg.slice(1).toLowerCase() : '').join('-');
    }
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  };

  const words = namePart.split(/\s+/).filter(Boolean);
  const capitalizedName = words.map((w, idx) => cleanWord(w, idx)).join(' ');
  const res = titleParts.length > 0 ? `${capitalizedName}, ${titleParts.join(', ')}` : capitalizedName;
  return res.replace(/[ \t]{2,}/g, ' ').trim();
}
