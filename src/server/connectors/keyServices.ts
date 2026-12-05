/**
 * RARE — real API-key connectors: research, media, productivity, communication.
 *
 * Every entry here is a genuine service with a documented public API and a
 * static credential. The endpoints, auth placement and paths are the services'
 * own documented values. Nothing is stubbed: `test()` makes a real call and
 * `action()` performs a real operation.
 *
 * A service is only listed once its API is real and reachable. Where a service
 * needs OAuth instead of a key it lives in oauth.ts, not here.
 */

import { makeApiKeyConnector, type ApiKeyServiceSpec } from './apiKeyFactory.js';
import type { ConnectorDefinition } from './types.js';

const SPECS: ApiKeyServiceSpec[] = [
  // ---------------------------------------------------------------- research
  {
    id: 'brave-search',
    name: 'Brave Search',
    category: 'search',
    description: 'Independent web search index — results, news and snippets.',
    docsUrl: 'https://api-dashboard.search.brave.com/app/keys',
    baseUrl: 'https://api.search.brave.com/res/v1',
    auth: { kind: 'header', field: 'apiKey', header: 'X-Subscription-Token' },
    credentialFields: [
      { key: 'apiKey', label: 'Subscription token', secret: true, required: true, help: 'Free plan: 2,000 queries/month.' },
    ],
    test: { path: '/web/search?q=rare&count=1', accountPath: 'query.original' },
    actions: [
      {
        id: 'web_search',
        name: 'Web search',
        description: 'Search the web and return ranked results.',
        params: [
          { key: 'query', label: 'Query', type: 'string', required: true },
          { key: 'count', label: 'Results', type: 'number', required: false },
        ],
        request: (a) => ({ path: `/web/search?q=${encodeURIComponent(String(a.query))}&count=${Number(a.count) || 5}` }),
        pick: (d) => (d?.web?.results || []).map((r: any) => ({ title: r.title, url: r.url, description: r.description })),
      },
      {
        id: 'news_search',
        name: 'News search',
        description: 'Search recent news articles.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/news/search?q=${encodeURIComponent(String(a.query))}&count=5` }),
        pick: (d) => (d?.results || []).map((r: any) => ({ title: r.title, url: r.url, age: r.age })),
      },
    ],
  },
  {
    id: 'tavily',
    name: 'Tavily',
    category: 'search',
    description: 'Search API built for AI agents — answers plus source URLs.',
    docsUrl: 'https://app.tavily.com/home',
    baseUrl: 'https://api.tavily.com',
    auth: { kind: 'bearer', field: 'apiKey' },
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'tvly-…', help: 'Free tier: 1,000 credits/month.' },
    ],
    test: { path: '/search', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: { query: 'rare', max_results: 1 } },
    actions: [
      {
        id: 'search',
        name: 'Search',
        description: 'Search the web and return an answer with sources.',
        params: [
          { key: 'query', label: 'Query', type: 'string', required: true },
          { key: 'max_results', label: 'Max results', type: 'number', required: false },
        ],
        request: (a) => ({
          method: 'POST',
          path: '/search',
          body: { query: String(a.query), max_results: Number(a.max_results) || 5, include_answer: true },
        }),
        pick: (d) => ({ answer: d?.answer, results: (d?.results || []).map((r: any) => ({ title: r.title, url: r.url })) }),
      },
    ],
  },
  {
    id: 'semantic-scholar',
    name: 'Semantic Scholar',
    category: 'search',
    description: 'Academic paper search across 200M+ publications.',
    docsUrl: 'https://www.semanticscholar.org/product/api',
    baseUrl: 'https://api.semanticscholar.org/graph/v1',
    auth: { kind: 'header', field: 'apiKey', header: 'x-api-key' },
    credentialFields: [
      { key: 'apiKey', label: 'API key (optional)', secret: true, required: false, help: 'Works without a key at a lower rate limit; a free key raises it.' },
    ],
    test: { path: '/paper/search?query=transformer&limit=1&fields=title' },
    actions: [
      {
        id: 'search_papers',
        name: 'Search papers',
        description: 'Search papers by title/abstract.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/paper/search?query=${encodeURIComponent(String(a.query))}&limit=10&fields=title,year,authors,url,citationCount` }),
        pick: (d) => d?.data,
      },
      {
        id: 'get_paper',
        name: 'Get paper',
        description: 'Fetch one paper by its Semantic Scholar id.',
        params: [{ key: 'paperId', label: 'Paper id', type: 'string', required: true }],
        request: (a) => ({ path: `/paper/${encodeURIComponent(String(a.paperId))}?fields=title,abstract,year,authors,url,citationCount,references.title` }),
      },
    ],
  },
  {
    id: 'crossref',
    name: 'Crossref',
    category: 'search',
    description: 'DOI metadata for scholarly works — no key required.',
    docsUrl: 'https://api.crossref.org/swagger-ui/index.html',
    baseUrl: 'https://api.crossref.org',
    auth: { kind: 'query', field: 'mailto', param: 'mailto' },
    credentialFields: [
      { key: 'mailto', label: 'Your email (polite pool)', secret: false, required: true, help: 'Crossref asks for a contact email; it is not a secret.' },
    ],
    test: { path: '/works?rows=1&select=DOI,title' },
    actions: [
      {
        id: 'search_works',
        name: 'Search works',
        description: 'Search scholarly works by title/author.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/works?query=${encodeURIComponent(String(a.query))}&rows=10&select=DOI,title,author,issued,URL` }),
        pick: (d) => d?.message?.items,
      },
      {
        id: 'get_work',
        name: 'Get work by DOI',
        description: 'Fetch metadata for one DOI.',
        params: [{ key: 'doi', label: 'DOI', type: 'string', required: true }],
        request: (a) => ({ path: `/works/${encodeURIComponent(String(a.doi))}` }),
        pick: (d) => d?.message,
      },
    ],
  },
  {
    id: 'openalex',
    name: 'OpenAlex',
    category: 'search',
    description: 'Open catalogue of scholarly works, authors and institutions.',
    docsUrl: 'https://docs.openalex.org/',
    baseUrl: 'https://api.openalex.org',
    auth: { kind: 'query', field: 'mailto', param: 'mailto' },
    credentialFields: [
      { key: 'mailto', label: 'Your email (polite pool)', secret: false, required: true, help: 'OpenAlex asks for a contact email; it is not a secret.' },
    ],
    test: { path: '/works?per-page=1&select=id,title' },
    actions: [
      {
        id: 'search_works',
        name: 'Search works',
        description: 'Search scholarly works.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/works?search=${encodeURIComponent(String(a.query))}&per-page=10&select=id,title,publication_year,doi,cited_by_count` }),
        pick: (d) => d?.results,
      },
      {
        id: 'search_authors',
        name: 'Search authors',
        description: 'Search authors by name.',
        params: [{ key: 'query', label: 'Name', type: 'string', required: true }],
        request: (a) => ({ path: `/authors?search=${encodeURIComponent(String(a.query))}&per-page=10&select=id,display_name,works_count,cited_by_count` }),
        pick: (d) => d?.results,
      },
    ],
  },
  {
    id: 'arxiv',
    name: 'arXiv',
    category: 'search',
    description: 'Preprint search across physics, maths, CS and more.',
    docsUrl: 'https://info.arxiv.org/help/api/index.html',
    baseUrl: 'http://export.arxiv.org/api',
    credentialFields: [],
    test: { path: '/query?search_query=all:transformer&max_results=1' },
    actions: [
      {
        id: 'search',
        name: 'Search preprints',
        description: 'Search arXiv by keyword.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/query?search_query=all:${encodeURIComponent(String(a.query))}&max_results=10&sortBy=relevance` }),
        pick: (d) => (typeof d === 'string' ? d.slice(0, 4000) : d),
      },
    ],
  },
  {
    id: 'pubmed',
    name: 'PubMed',
    category: 'search',
    description: 'Biomedical literature search via NCBI E-utilities.',
    docsUrl: 'https://www.ncbi.nlm.nih.gov/account/settings/',
    baseUrl: 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils',
    auth: { kind: 'query', field: 'apiKey', param: 'api_key' },
    credentialFields: [
      { key: 'apiKey', label: 'NCBI API key (optional)', secret: true, required: false, help: 'Works without a key at 3 req/s; a free key raises it to 10 req/s.' },
    ],
    test: { path: '/esearch.fcgi?db=pubmed&term=cancer&retmax=1&retmode=json' },
    actions: [
      {
        id: 'search',
        name: 'Search articles',
        description: 'Search PubMed and return matching ids.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/esearch.fcgi?db=pubmed&term=${encodeURIComponent(String(a.query))}&retmax=10&retmode=json` }),
        pick: (d) => d?.esearchresult,
      },
      {
        id: 'summaries',
        name: 'Article summaries',
        description: 'Fetch summaries for PubMed ids.',
        params: [{ key: 'ids', label: 'Comma-separated ids', type: 'string', required: true }],
        request: (a) => ({ path: `/esummary.fcgi?db=pubmed&id=${encodeURIComponent(String(a.ids))}&retmode=json` }),
        pick: (d) => d?.result,
      },
    ],
  },

  // ------------------------------------------------------------------- media
  {
    id: 'unsplash',
    name: 'Unsplash',
    category: 'media',
    description: 'Free high-resolution photography.',
    docsUrl: 'https://unsplash.com/oauth/applications',
    baseUrl: 'https://api.unsplash.com',
    auth: { kind: 'header', field: 'accessKey', header: 'Authorization', prefix: 'Client-ID ' },
    credentialFields: [
      { key: 'accessKey', label: 'Access key', secret: true, required: true, help: 'Free demo app: 50 requests/hour.' },
    ],
    test: { path: '/photos/random' },
    actions: [
      {
        id: 'search_photos',
        name: 'Search photos',
        description: 'Search photos by keyword.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/search/photos?query=${encodeURIComponent(String(a.query))}&per_page=10` }),
        pick: (d) => (d?.results || []).map((p: any) => ({ id: p.id, description: p.description, url: p.urls?.regular, author: p.user?.name })),
      },
    ],
  },
  {
    id: 'pexels',
    name: 'Pexels',
    category: 'media',
    description: 'Free stock photos and videos.',
    docsUrl: 'https://www.pexels.com/api/new/',
    baseUrl: 'https://api.pexels.com/v1',
    auth: { kind: 'header', field: 'apiKey', header: 'Authorization' },
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, help: 'Free: 200 requests/hour.' },
    ],
    test: { path: '/curated?per_page=1' },
    actions: [
      {
        id: 'search_photos',
        name: 'Search photos',
        description: 'Search photos by keyword.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: true }],
        request: (a) => ({ path: `/search?query=${encodeURIComponent(String(a.query))}&per_page=10` }),
        pick: (d) => (d?.photos || []).map((p: any) => ({ id: p.id, alt: p.alt, url: p.src?.large, photographer: p.photographer })),
      },
    ],
  },
  {
    id: 'openweather',
    name: 'OpenWeather',
    category: 'other',
    description: 'Current weather and forecasts worldwide.',
    docsUrl: 'https://home.openweathermap.org/api_keys',
    baseUrl: 'https://api.openweathermap.org/data/2.5',
    auth: { kind: 'query', field: 'apiKey', param: 'appid' },
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, help: 'Free tier: 1,000 calls/day.' },
    ],
    test: { path: '/weather?q=London&units=metric' },
    actions: [
      {
        id: 'current_weather',
        name: 'Current weather',
        description: 'Current conditions for a city.',
        params: [{ key: 'city', label: 'City', type: 'string', required: true }],
        request: (a) => ({ path: `/weather?q=${encodeURIComponent(String(a.city))}&units=metric` }),
        pick: (d) => ({ city: d?.name, tempC: d?.main?.temp, feelsLikeC: d?.main?.feels_like, conditions: d?.weather?.[0]?.description, humidity: d?.main?.humidity }),
      },
      {
        id: 'forecast',
        name: 'Forecast',
        description: '5-day / 3-hour forecast for a city.',
        params: [{ key: 'city', label: 'City', type: 'string', required: true }],
        request: (a) => ({ path: `/forecast?q=${encodeURIComponent(String(a.city))}&units=metric&cnt=8` }),
        pick: (d) => (d?.list || []).map((x: any) => ({ at: x.dt_txt, tempC: x.main?.temp, conditions: x.weather?.[0]?.description })),
      },
    ],
  },

  // ---------------------------------------------------------- communication
  {
    id: 'telegram',
    name: 'Telegram',
    category: 'communication',
    description: 'Send and receive messages through a Telegram bot.',
    docsUrl: 'https://t.me/BotFather',
    baseUrl: 'https://api.telegram.org',
    credentialFields: [
      { key: 'botToken', label: 'Bot token', secret: true, required: true, placeholder: '123456:ABC-DEF…', help: 'Create a bot with @BotFather; the token is free.' },
    ],
    test: { path: (c) => `/bot${c.botToken}/getMe`, accountPath: 'result.username' },
    actions: [
      {
        id: 'send_message',
        name: 'Send message',
        description: 'Send a text message to a chat.',
        mutating: true,
        params: [
          { key: 'chat_id', label: 'Chat id', type: 'string', required: true },
          { key: 'text', label: 'Text', type: 'string', required: true },
        ],
        request: (a) => ({ method: 'POST', path: `/bot${String((a.__creds as any)?.botToken ?? '')}/sendMessage`, body: { chat_id: a.chat_id, text: a.text } }),
      },
      {
        id: 'get_updates',
        name: 'Get updates',
        description: 'Read recent messages sent to the bot.',
        request: (a) => ({ path: `/bot${String((a.__creds as any)?.botToken ?? '')}/getUpdates` }),
        pick: (d) => d?.result,
      },
    ],
  },
  {
    id: 'discord',
    name: 'Discord',
    category: 'communication',
    description: 'Post messages and read servers through a Discord bot.',
    docsUrl: 'https://discord.com/developers/applications',
    baseUrl: 'https://discord.com/api/v10',
    auth: { kind: 'header', field: 'botToken', header: 'Authorization', prefix: 'Bot ' },
    credentialFields: [
      { key: 'botToken', label: 'Bot token', secret: true, required: true, help: 'Create an application and a bot; the token is free.' },
    ],
    test: { path: '/users/@me', accountPath: 'username' },
    actions: [
      {
        id: 'list_guilds',
        name: 'List servers',
        description: 'Servers the bot is a member of.',
        request: () => ({ path: '/users/@me/guilds' }),
        pick: (d) => (Array.isArray(d) ? d.map((g: any) => ({ id: g.id, name: g.name })) : d),
      },
      {
        id: 'send_message',
        name: 'Send message',
        description: 'Post a message to a channel.',
        mutating: true,
        params: [
          { key: 'channel_id', label: 'Channel id', type: 'string', required: true },
          { key: 'content', label: 'Message', type: 'string', required: true },
        ],
        request: (a) => ({ method: 'POST', path: `/channels/${String(a.channel_id)}/messages`, body: { content: a.content } }),
      },
    ],
  },
  {
    id: 'sendgrid',
    name: 'SendGrid',
    category: 'communication',
    description: 'Transactional email delivery.',
    docsUrl: 'https://app.sendgrid.com/settings/api_keys',
    baseUrl: 'https://api.sendgrid.com/v3',
    auth: { kind: 'bearer', field: 'apiKey' },
    credentialFields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'SG.…', help: 'Free tier: 100 emails/day.' },
    ],
    test: { path: '/scopes' },
    actions: [
      {
        id: 'send_email',
        name: 'Send email',
        description: 'Send a transactional email.',
        mutating: true,
        params: [
          { key: 'to', label: 'To', type: 'string', required: true },
          { key: 'from', label: 'From', type: 'string', required: true },
          { key: 'subject', label: 'Subject', type: 'string', required: true },
          { key: 'text', label: 'Body', type: 'string', required: true },
        ],
        request: (a) => ({
          method: 'POST',
          path: '/mail/send',
          body: {
            personalizations: [{ to: [{ email: String(a.to) }] }],
            from: { email: String(a.from) },
            subject: String(a.subject),
            content: [{ type: 'text/plain', value: String(a.text) }],
          },
        }),
        pick: () => ({ accepted: true }),
      },
      {
        id: 'list_templates',
        name: 'List templates',
        description: 'List transactional templates.',
        request: () => ({ path: '/templates?generations=dynamic' }),
        pick: (d) => d?.templates,
      },
    ],
  },
  {
    id: 'twilio',
    name: 'Twilio',
    category: 'communication',
    description: 'Programmable SMS and voice.',
    docsUrl: 'https://console.twilio.com/',
    baseUrl: 'https://api.twilio.com/2010-04-01',
    auth: { kind: 'basic', userField: 'accountSid', passField: 'authToken' },
    credentialFields: [
      { key: 'accountSid', label: 'Account SID', secret: false, required: true, placeholder: 'AC…' },
      { key: 'authToken', label: 'Auth token', secret: true, required: true },
    ],
    test: { path: (c) => `/Accounts/${c.accountSid}.json` },
    actions: [
      {
        id: 'send_sms',
        name: 'Send SMS',
        description: 'Send an SMS message.',
        mutating: true,
        params: [
          { key: 'to', label: 'To (E.164)', type: 'string', required: true },
          { key: 'from', label: 'From (E.164)', type: 'string', required: true },
          { key: 'body', label: 'Message', type: 'string', required: true },
        ],
        request: (a) => ({
          method: 'POST',
          path: `/Accounts/${String((a.__creds as any)?.accountSid ?? '')}/Messages.json`,
          body: new URLSearchParams({ To: String(a.to), From: String(a.from), Body: String(a.body) }).toString(),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        }),
      },
      {
        id: 'list_messages',
        name: 'List messages',
        description: 'Recent messages on the account.',
        request: (a) => ({ path: `/Accounts/${String((a.__creds as any)?.accountSid ?? '')}/Messages.json?PageSize=10` }),
        pick: (d) => d?.messages,
      },
    ],
  },

  // ------------------------------------------------------------ productivity
  {
    id: 'notion',
    name: 'Notion',
    category: 'productivity',
    description: 'Search, read and create pages and database entries.',
    docsUrl: 'https://www.notion.so/my-integrations',
    baseUrl: 'https://api.notion.com/v1',
    auth: { kind: 'bearer', field: 'token' },
    credentialFields: [
      { key: 'token', label: 'Internal integration token', secret: true, required: true, placeholder: 'ntn_… or secret_…', help: 'Create an internal integration, then share the pages with it.' },
    ],
    defaultHeaders: { 'Notion-Version': '2022-06-28' },
    test: { path: '/users/me', accountPath: 'name' },
    actions: [
      {
        id: 'search',
        name: 'Search',
        description: 'Search pages and databases shared with the integration.',
        params: [{ key: 'query', label: 'Query', type: 'string', required: false }],
        request: (a) => ({ method: 'POST', path: '/search', body: { query: String(a.query || ''), page_size: 10 } }),
        pick: (d) => (d?.results || []).map((r: any) => ({ id: r.id, type: r.object, title: r.properties?.title?.title?.[0]?.plain_text || r.title?.[0]?.plain_text })),
      },
      {
        id: 'get_page',
        name: 'Get page',
        description: 'Read a page and its properties.',
        params: [{ key: 'page_id', label: 'Page id', type: 'string', required: true }],
        request: (a) => ({ path: `/pages/${String(a.page_id)}` }),
      },
      {
        id: 'create_page',
        name: 'Create page',
        description: 'Create a page under a parent page or database.',
        mutating: true,
        params: [
          { key: 'parent_id', label: 'Parent id', type: 'string', required: true },
          { key: 'title', label: 'Title', type: 'string', required: true },
        ],
        request: (a) => ({
          method: 'POST',
          path: '/pages',
          body: {
            parent: { page_id: String(a.parent_id) },
            properties: { title: { title: [{ text: { content: String(a.title) } }] } },
          },
        }),
        pick: (d) => ({ id: d?.id, url: d?.url }),
      },
    ],
  },
  {
    id: 'linear',
    name: 'Linear',
    category: 'dev',
    description: 'Issue tracking and project planning.',
    docsUrl: 'https://linear.app/settings/api',
    baseUrl: 'https://api.linear.app',
    auth: { kind: 'header', field: 'apiKey', header: 'Authorization' },
    credentialFields: [
      { key: 'apiKey', label: 'Personal API key', secret: true, required: true, placeholder: 'lin_api_…' },
    ],
    test: {
      path: '/graphql',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { query: '{ viewer { id name email } }' },
      accountPath: 'data.viewer.name',
    },
    actions: [
      {
        id: 'list_issues',
        name: 'List issues',
        description: 'Recent issues in the workspace.',
        request: () => ({
          method: 'POST',
          path: '/graphql',
          body: { query: '{ issues(first: 10) { nodes { id identifier title state { name } } } }' },
        }),
        pick: (d) => d?.data?.issues?.nodes,
      },
      {
        id: 'create_issue',
        name: 'Create issue',
        description: 'Create an issue in a team.',
        mutating: true,
        params: [
          { key: 'teamId', label: 'Team id', type: 'string', required: true },
          { key: 'title', label: 'Title', type: 'string', required: true },
        ],
        request: (a) => ({
          method: 'POST',
          path: '/graphql',
          body: {
            query: 'mutation($t:String!,$ti:String!){ issueCreate(input:{teamId:$t,title:$ti}){ success issue { id identifier title } } }',
            variables: { t: String(a.teamId), ti: String(a.title) },
          },
        }),
        pick: (d) => d?.data?.issueCreate,
      },
    ],
  },
  {
    id: 'airtable',
    name: 'Airtable',
    category: 'data',
    description: 'Read and write records in Airtable bases.',
    docsUrl: 'https://airtable.com/create/tokens',
    baseUrl: 'https://api.airtable.com/v0',
    auth: { kind: 'bearer', field: 'token' },
    credentialFields: [
      { key: 'token', label: 'Personal access token', secret: true, required: true, placeholder: 'pat…' },
    ],
    test: { path: '/meta/whoami', accountPath: 'email' },
    actions: [
      {
        id: 'list_records',
        name: 'List records',
        description: 'List records in a table.',
        params: [
          { key: 'baseId', label: 'Base id', type: 'string', required: true },
          { key: 'table', label: 'Table name', type: 'string', required: true },
        ],
        request: (a) => ({ path: `/${String(a.baseId)}/${encodeURIComponent(String(a.table))}?maxRecords=10` }),
        pick: (d) => d?.records,
      },
      {
        id: 'create_record',
        name: 'Create record',
        description: 'Create a record in a table.',
        mutating: true,
        params: [
          { key: 'baseId', label: 'Base id', type: 'string', required: true },
          { key: 'table', label: 'Table name', type: 'string', required: true },
          { key: 'fields', label: 'Fields (JSON)', type: 'json', required: true },
        ],
        request: (a) => ({
          method: 'POST',
          path: `/${String(a.baseId)}/${encodeURIComponent(String(a.table))}`,
          body: { fields: typeof a.fields === 'string' ? JSON.parse(String(a.fields)) : a.fields },
        }),
        pick: (d) => ({ id: d?.id, createdTime: d?.createdTime }),
      },
    ],
  },
  {
    id: 'todoist',
    name: 'Todoist',
    category: 'productivity',
    description: 'Tasks, projects and due dates.',
    docsUrl: 'https://app.todoist.com/app/settings/integrations/developer',
    baseUrl: 'https://api.todoist.com/rest/v2',
    auth: { kind: 'bearer', field: 'token' },
    credentialFields: [
      { key: 'token', label: 'API token', secret: true, required: true, help: 'Free plan includes the REST API.' },
    ],
    test: { path: '/projects' },
    actions: [
      {
        id: 'list_tasks',
        name: 'List tasks',
        description: 'List active tasks.',
        request: () => ({ path: '/tasks' }),
        pick: (d) => (Array.isArray(d) ? d.map((t: any) => ({ id: t.id, content: t.content, due: t.due?.date, priority: t.priority })) : d),
      },
      {
        id: 'create_task',
        name: 'Create task',
        description: 'Create a task, optionally with a due date.',
        mutating: true,
        params: [
          { key: 'content', label: 'Task', type: 'string', required: true },
          { key: 'due_string', label: 'Due (natural language)', type: 'string', required: false },
        ],
        request: (a) => ({ method: 'POST', path: '/tasks', body: { content: String(a.content), ...(a.due_string ? { due_string: String(a.due_string) } : {}) } }),
        pick: (d) => ({ id: d?.id, content: d?.content, due: d?.due }),
      },
      {
        id: 'complete_task',
        name: 'Complete task',
        description: 'Close a task by id.',
        mutating: true,
        params: [{ key: 'task_id', label: 'Task id', type: 'string', required: true }],
        request: (a) => ({ method: 'POST', path: `/tasks/${String(a.task_id)}/close` }),
        pick: () => ({ closed: true }),
      },
    ],
  },
  {
    id: 'trello',
    name: 'Trello',
    category: 'productivity',
    description: 'Boards, lists and cards.',
    docsUrl: 'https://trello.com/power-ups/admin',
    baseUrl: 'https://api.trello.com/1',
    auth: { kind: 'query', field: 'key', param: 'key' },
    extraQuery: (c) => (c.token ? { token: c.token } : ({} as Record<string, string>)),
    credentialFields: [
      { key: 'key', label: 'API key', secret: false, required: true },
      { key: 'token', label: 'Token', secret: true, required: true },
    ],
    test: { path: '/members/me', accountPath: 'username' },
    actions: [
      {
        id: 'list_boards',
        name: 'List boards',
        description: 'Boards the member can see.',
        request: () => ({ path: '/members/me/boards' }),
        pick: (d) => (Array.isArray(d) ? d.map((b: any) => ({ id: b.id, name: b.name })) : d),
      },
      {
        id: 'create_card',
        name: 'Create card',
        description: 'Create a card in a list.',
        mutating: true,
        params: [
          { key: 'listId', label: 'List id', type: 'string', required: true },
          { key: 'name', label: 'Card name', type: 'string', required: true },
        ],
        request: (a) => ({ method: 'POST', path: `/cards?idList=${encodeURIComponent(String(a.listId))}&name=${encodeURIComponent(String(a.name))}` }),
        pick: (d) => ({ id: d?.id, name: d?.name, url: d?.shortUrl }),
      },
    ],
  },
];

export const KEY_SERVICE_CONNECTORS: ConnectorDefinition[] = SPECS.map(makeApiKeyConnector);
