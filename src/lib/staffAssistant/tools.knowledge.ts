import 'server-only';
import { KFC_KEY_PREFIX, TOPICS, isTopic, redactExample } from '@/lib/agentKnowledge';
import { createSupabaseAdminClient } from '@/lib/supabase/admin';
import { cleanText, cleanYear, getWorkshopSettings } from '@/lib/workshopAgenda';
import { matchService } from '@/lib/workshopAgent';
import { keyTypeFrom, pickPrice, priceSentence } from '@/lib/workshopPriceRule';
import { listPrices } from '@/lib/workshopPrices';
import type { AssistantContext, AssistantTool, ToolOutcome } from './types';
import { assistantKey, checkFact, rankHits } from './knowledge.ts';

/*
 * Wat de teamassistent weet (K3): de bevestigde kennis van het kantoor, de
 * prijslijst en de handleidingen uit docs/ — en hoe hij bijleert.
 *
 * De regel van 0086 geldt onverkort: alleen een rij met status 'confirmed'
 * mag als feit worden uitgesproken. `remember` schrijft daarom nooit een feit,
 * alleen een voorstel; het kantoor bevestigt het op
 * /admin/agenda/antwoorden. Een voorstel komt alleen uit de zoekactie als er
 * expliciet om gevraagd wordt, en dan met het label "(nog niet bevestigd)".
 *
 * De service-role-client leest en schrijft; wie mag vragen is al beslist door
 * de route en door `roles` hieronder.
 */

const ANSWERS_HREF = '/admin/agenda/antwoorden';
const db = () => createSupabaseAdminClient();
/* 42P01 tabel bestaat niet, 42703 kolom bestaat niet (migratie 0163 nog niet gedraaid), PGRST2xx schema-cache. */
const missing = (error: { code?: string } | null) =>
  !!error && ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '');

const line = (value: unknown, max: number) => cleanText(value, max);
const day = (stamp: unknown) => (typeof stamp === 'string' ? stamp.slice(0, 10) : null);

/* ── 1. zoeken in de kennis en de handleidingen ───────────────────────── */

interface KnowRow {
  key: string; topic: string; question: string; answer: string | null; rule: string | null;
  status: string; approved_at: string | null; updated_at: string | null;
}
const KNOW_COLUMNS = 'key, topic, question, answer, rule, status, approved_at, updated_at';

async function findKnowledge(query: string, topic: string | null, statuses: string[]): Promise<KnowRow[]> {
  const base = () => {
    let q = db().from('agent_knowledge').select(KNOW_COLUMNS).like('key', `${KFC_KEY_PREFIX}%`).in('status', statuses).limit(25);
    if (topic) q = q.eq('topic', topic);
    return q;
  };
  /* Nederlandse woordstammen: "aangeleerd" vindt "aanleren". */
  const full = await base().textSearch('search', query, { config: 'dutch', type: 'websearch' });
  if (!full.error && full.data?.length) return full.data as KnowRow[];
  if (full.error && !missing(full.error)) throw new Error(`knowledge: ${full.error.message}`);
  /* Niets gevonden of nog geen zoekkolom: gewoon op de letters zoeken. */
  const like = `%${query.replace(/[%_\\]/g, ' ').slice(0, 80)}%`;
  const loose = await base().or(`question.ilike.${like},answer.ilike.${like},rule.ilike.${like}`);
  if (loose.error) throw new Error(`knowledge: ${loose.error.message}`);
  return (loose.data ?? []) as KnowRow[];
}

interface DocRow { slug: string; title: string; body: string; source: string }

async function findDocs(query: string): Promise<DocRow[]> {
  const base = () => db().from('kfc_assistant_docs').select('slug, title, body, source').limit(10);
  const full = await base().textSearch('search', query, { config: 'dutch', type: 'websearch' });
  if (full.error) {
    /* Geen tabel = 0163 of de seed nog niet gedraaid: dan zijn er simpelweg geen handleidingen. */
    if (!missing(full.error)) console.error('[assistant docs]', full.error);
    return [];
  }
  if (full.data?.length) return full.data as DocRow[];
  const like = `%${query.replace(/[%_\\]/g, ' ').slice(0, 80)}%`;
  const loose = await base().or(`title.ilike.${like},body.ilike.${like}`);
  if (loose.error) console.error('[assistant docs]', loose.error);
  return (loose.data ?? []) as DocRow[];
}

const searchKnowledge: AssistantTool = {
  name: 'search_knowledge',
  description:
    'Zoek in wat het kantoor heeft bevestigd over KeyForCars (openingstijden, garantie, wat we doen, werkwijze) en in de handleidingen. '
    + 'Gebruik dit voordat je een vraag over het bedrijf beantwoordt. Alleen bevestigde feiten mogen als feit worden gezegd; '
    + 'zet include_proposals alleen op true als iemand vraagt wat er nog beoordeeld moet worden.',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'De vraag of de steekwoorden, in het Nederlands.' },
      topic: { type: 'string', enum: [...TOPICS], description: 'Beperk tot één onderwerp.' },
      include_proposals: { type: 'boolean', description: 'Ook nog niet bevestigde voorstellen meenemen.' },
    },
    required: ['query'],
  },
  roles: ['office', 'warehouse'],
  async run(input: unknown, ctx: AssistantContext): Promise<string> {
    const body = (input ?? {}) as Record<string, unknown>;
    const query = line(body.query, 200);
    if (!query) return ctx.english ? 'Ask me what to look up.' : 'Zeg waar ik op moet zoeken.';
    const topic = isTopic(body.topic) ? body.topic : null;
    const proposals = body.include_proposals === true;

    let rows: KnowRow[];
    let docs: DocRow[];
    try {
      [rows, docs] = await Promise.all([
        findKnowledge(query, topic, proposals ? ['confirmed', 'proposed'] : ['confirmed']),
        findDocs(query),
      ]);
    } catch (error) {
      console.error('[assistant knowledge]', error);
      return ctx.english ? 'The knowledge base cannot be read right now.' : 'De kennis kan nu niet worden gelezen.';
    }

    /* Prijzen hoort het magazijn niet van hier te krijgen: die staan in de prijslijst en gaan via workshop_price. */
    if (ctx.role !== 'office') rows = rows.filter((r) => r.topic !== 'prices');

    const picked = rankHits(
      rows.map((r) => ({
        key: r.key, confirmed: r.status === 'confirmed', row: r,
        text: `${r.question} ${r.answer ?? ''} ${r.rule ?? ''}`,
      })),
      query,
    ).map((hit) => hit.row);

    const facts = picked.map((r) => {
      const said = r.answer ?? r.rule ?? '';
      const stamp = r.status === 'confirmed'
        ? `bevestigd op ${day(r.approved_at) ?? day(r.updated_at) ?? 'onbekend'}`
        : '(nog niet bevestigd)';
      return `- [${r.topic}] ${r.question}\n  ${said}${r.answer && r.rule ? `\n  Regel: ${r.rule}` : ''}\n  ${stamp} · ${r.key}`;
    });

    const manuals = rankHits(docs.map((d) => ({ key: d.slug, text: `${d.title} ${d.body}`, row: d })), query, 3)
      .map((hit) => `- ${hit.row.title} (${hit.row.source})\n  ${hit.row.body.replace(/\s+/g, ' ').slice(0, 400)}`);

    if (!facts.length && !manuals.length) {
      return ctx.english
        ? `Nothing confirmed about this. Do not improvise; the office adds answers at ${ANSWERS_HREF}.`
        : `Hier is niets over bevestigd. Verzin niets; het kantoor zet antwoorden op ${ANSWERS_HREF}.`;
    }
    return [
      facts.length ? `Bevestigde kennis:\n${facts.join('\n')}` : 'Geen bevestigde kennis hierover.',
      manuals.length ? `Uit de handleidingen:\n${manuals.join('\n')}` : '',
      'Zeg alleen wat hierboven staat. Een regel met "(nog niet bevestigd)" is geen feit.',
    ].filter(Boolean).join('\n\n');
  },
};

/* ── 2. de prijslijst ─────────────────────────────────────────────────── */

const ASK: Record<string, string> = {
  key_type: 'om wat voor sleutel het gaat (zonder afstandsbediening, met afstandsbediening of keyless)',
  make: 'het merk van de auto',
  model: 'het model',
  year: 'het bouwjaar',
};

const workshopPrice: AssistantTool = {
  name: 'workshop_price',
  description:
    'De bevestigde prijs uit de werkplaatsprijslijst voor een auto. Noem nooit zelf een bedrag: alleen wat dit teruggeeft. '
    + 'Vraagt dit om meer gegevens, vraag die dan eerst aan de collega en roep het opnieuw aan.',
  input_schema: {
    type: 'object',
    properties: {
      make: { type: 'string', description: 'Merk, bijvoorbeeld BMW of Volkswagen.' },
      model: { type: 'string', description: 'Model, bijvoorbeeld 3 Serie.' },
      year: { type: 'integer', description: 'Bouwjaar, bijvoorbeeld 2018.' },
      key_type: { type: 'string', description: "Soort sleutel: 'zonder_afstandsbediening', 'met_afstandsbediening', 'keyless', of hoe de collega het zegt." },
      service: { type: 'string', description: 'De dienst, bijvoorbeeld sleutel-bijmaken. Weggelaten: de eerste dienst uit de instellingen.' },
    },
    required: ['make'],
  },
  roles: ['office', 'warehouse'],
  async run(input: unknown, ctx: AssistantContext): Promise<string> {
    const body = (input ?? {}) as Record<string, unknown>;
    const yearGiven = body.year != null && body.year !== '';
    const year = yearGiven ? cleanYear(body.year) : null;
    if (yearGiven && year == null) return 'Dat is geen bouwjaar; noem er een zoals 2018.';
    try {
      const settings = await getWorkshopSettings();
      /* Zelfde keuze als /api/agent/workshop/price; zonder dienst de eerste actieve, want de prijslijst begint bij sleutel bijmaken. */
      const service = matchService(settings.services, body.service) ?? settings.services.find((s) => s.active) ?? null;
      if (!service) return 'Er zijn nog geen diensten ingesteld, dus er is geen prijs.';
      const rows = (await listPrices('bevestigd')) ?? [];
      const answer = pickPrice(rows, {
        serviceCode: service.code,
        keyType: keyTypeFrom(body.key_type),
        make: line(body.make, 60),
        model: line(body.model, 80),
        year,
      });
      const what = `${service.name_nl}${line(body.make, 60) ? ` · ${line(body.make, 60)}` : ''}`;
      if (answer.result === 'need_info') {
        return `Nog geen prijs: vraag eerst ${answer.missing.map((part) => ASK[part]).join(' en ')}. (${what})`;
      }
      if (answer.result === 'no_price') {
        return `Hier staat geen bevestigde prijs voor in de prijslijst (${what}). Schat niets; het kantoor bevestigt de prijs op /admin/agenda/prijzen.`;
      }
      const row = answer.row;
      const scope = [
        row.key_type ? row.key_type.replaceAll('_', ' ') : null,
        row.make, row.model,
        row.from_year || row.to_year ? `${row.from_year ?? ''}-${row.to_year ?? ''}` : null,
      ].filter(Boolean).join(' · ');
      return `${service.name_nl}: ${priceSentence(row, ctx.english)}${scope ? ` (geldt voor ${scope})` : ''}.`;
    } catch (error) {
      console.error('[assistant price]', error);
      return 'De prijslijst kan nu niet worden gelezen.';
    }
  },
};

/* ── 3. bijleren: voorstellen, nooit bevestigen ───────────────────────── */

const remember: AssistantTool = {
  name: 'remember',
  description:
    'Onthoud iets over de werkwijze of het bedrijf dat de assistent nog niet wist. Het wordt een voorstel: het kantoor bevestigt het '
    + 'in Antwoorden assistent en pas daarna mag het als feit worden gezegd. Geen prijzen, geen contactgegevens, geen wachtwoorden.',
  input_schema: {
    type: 'object',
    properties: {
      fact: { type: 'string', description: 'Het feit in één of twee zinnen, 10 tot 400 tekens.' },
      topic: { type: 'string', enum: [...TOPICS], description: 'Het onderwerp waar het bij hoort.' },
      about: { type: 'string', description: 'De vraag waar dit het antwoord op is, zoals een collega die zou stellen.' },
      evidence: { type: 'string', description: 'Het stukje gesprek waar dit uit komt, zodat het kantoor het kan nalopen.' },
    },
    required: ['fact', 'topic'],
  },
  roles: ['office', 'warehouse'],
  async run(input: unknown, ctx: AssistantContext): Promise<ToolOutcome> {
    const body = (input ?? {}) as Record<string, unknown>;
    const checked = checkFact(body.fact);
    if (!checked.ok) return { text: `Niet onthouden. ${checked.reason}` };
    const fact = checked.fact;
    const topic = isTopic(body.topic) ? body.topic : 'other';
    const question = line(body.about, 300) ?? fact.split(/(?<=[.!?])\s/)[0].slice(0, 300);
    const stamp = new Date().toISOString();
    const row = {
      key: assistantKey(fact),
      topic,
      question,
      answer: fact,
      status: 'proposed',
      source: `assistent ${stamp.slice(0, 10)}${ctx.user.email ? ` · ${ctx.user.email}` : ''}`.slice(0, 200),
      proposed_by: ctx.user.id,
      proposed_at: stamp,
      evidence: redactExample(body.evidence) || null,
      updated_at: stamp,
    };
    const { error } = await db().from('agent_knowledge').insert(row);
    if (error?.code === '23505') {
      return { text: 'Dit staat er al; het kantoor beoordeelt het nog.', href: ANSWERS_HREF };
    }
    if (error) {
      console.error('[assistant remember]', error);
      return { text: 'Niet onthouden: de kennis kan nu niet worden bijgewerkt.' };
    }
    return { text: 'Genoteerd als voorstel; kantoor bevestigt het in Antwoorden assistent.', href: ANSWERS_HREF };
  },
};

export const knowledgeTools: AssistantTool[] = [searchKnowledge, workshopPrice, remember];
