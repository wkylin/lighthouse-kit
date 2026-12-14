import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { analyzeSource } from '../src/wiki/source.mjs'

async function fixture(files, run) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lhkit-wiki-source-'))
  try {
    for (const [file, content] of Object.entries(files)) {
      const target = path.join(root, file)
      await mkdir(path.dirname(target), { recursive: true })
      await writeFile(target, content)
    }
    return await run(root)
  } finally { await rm(root, { recursive: true, force: true }) }
}

test('Vue route objects: nested, alias, redirects, lazy pages and direct feature imports', async () => {
  await fixture({
    'src/router/index.ts': `
      import Home from '../pages/Home.vue'
      const Profile = () => import('../pages/Profile.vue')
      const childRoutes = [{path: 'profile/:id?', component: Profile, alias: '/people/:id?'}]
      export const routes = [
        { path: '/', component: Home, children: [
          { path: 'old', redirect: '/new' }, ...childRoutes,
          { path: \`/\${dynamic}\`, component: Home }
        ] },
      ]
    `,
    'src/pages/Home.vue': `<script setup>import { stuff } from '@/features/home/data'</script><template><main /></template>`,
    'src/pages/Profile.vue': '<template><p>Profile</p></template>',
    'src/features/home/data.ts': 'export const stuff = true',
  }, async root => {
    const graph = await analyzeSource(root)
    const ids = new Set(graph.nodes.map(n => n.id))
    for (const id of ['route:/', 'route:/old', 'route:/new', 'route:/profile/:id?', 'route:/people/:id?', 'file:src/pages/Home.vue', 'file:src/pages/Profile.vue', 'module:src/features/home']) assert.ok(ids.has(id), id)
    assert.ok(graph.edges.some(e => e.source === 'route:/profile/:id?' && e.target === 'file:src/pages/Profile.vue' && e.type === 'renders'))
    assert.ok(graph.edges.some(e => e.source === 'route:/people/:id?' && e.target === 'route:/profile/:id?' && e.type === 'alias'))
    assert.ok(graph.edges.some(e => e.source === 'route:/old' && e.target === 'route:/new' && e.type === 'redirects'))
    assert.ok(graph.edges.some(e => e.source === 'file:src/pages/Home.vue' && e.target === 'module:src/features/home' && e.type === 'imports'))
    assert.equal(graph.nodes.find(n => n.id === 'route:/people/:id?').routeKind, 'alias')
    assert.equal(graph.nodes.find(n => n.id === 'route:/new').routeKind, 'redirect-target')
    assert.equal(graph.coverage.aliases, 1)
    assert.equal(graph.coverage.redirectTargetsOnly, 1)
    assert.equal(graph.coverage.partial, true)
    assert.ok(graph.coverage.unknown > 0)
    assert.ok(!JSON.stringify(graph).includes('dynamic'))
  })
})

test('React Router object definitions and JSX nested routes are read without executing code', async () => {
  await fixture({
    'src/router/index.tsx': `
      import Home from '../pages/Home'
      import Item from '../pages/Item'
      export const routes = [{ path:'/', element:<Home/>, children:[{path:'items/:id', element:<Item/>}] }]
    `,
    'src/App.jsx': `import Home from './pages/Home'; import Item from './pages/Item';
      // <Route path="/not-real" element={<Home/>} />
      const example = '<Route path="/also-not-real" element={<Home/>} />'
      export function App() { return <Routes><Route path="/catalog" element={<Home/>}><Route path="item/:id" element={<Item/>}/></Route></Routes> }`,
    'src/pages/Home.jsx': 'export default function Home() { return null }',
    'src/pages/Item.jsx': 'export default function Item() { return null }',
  }, async root => {
    const graph = await analyzeSource(root)
    const ids = new Set(graph.nodes.map(n => n.id))
    for (const id of ['route:/', 'route:/items/:id', 'route:/catalog', 'route:/catalog/item/:id']) assert.ok(ids.has(id), id)
    assert.ok(!ids.has('route:/not-real'))
    assert.ok(!ids.has('route:/also-not-real'))
    assert.ok(graph.edges.some(e => e.source === 'route:/items/:id' && e.target === 'file:src/pages/Item.jsx' && e.type === 'renders'))
    assert.ok(graph.edges.some(e => e.source === 'route:/catalog/item/:id' && e.target === 'file:src/pages/Item.jsx' && e.type === 'renders'))
  })
})

test('Vue router assembles imported and re-exported route arrays and named redirects', async () => {
  await fixture({
    'src/router/basic.ts': `import { childRoutes } from './modules'; const layout = [...childRoutes]; export const basicRoutes = [{path:'/m', children:layout}]`,
    'src/router/modules/index.ts': `export { childRoutes } from './mobile'`,
    'src/router/modules/mobile.ts': `const Page = () => import('../../pages/Page.vue'); export const childRoutes = [{path:'home', name:'home', component:Page}, {path:'start', redirect:{name:'home'}}]`,
    'src/pages/Page.vue': '<template><main /></template>',
  }, async root => {
    const graph = await analyzeSource(root)
    assert.ok(graph.nodes.some(n => n.id === 'route:/m/home' && n.file === 'src/router/modules/mobile.ts'))
    assert.ok(graph.edges.some(e => e.source === 'route:/m/home' && e.target === 'file:src/pages/Page.vue' && e.type === 'renders'))
    assert.ok(graph.edges.some(e => e.source === 'route:/m/start' && e.target === 'route:/m/home' && e.type === 'redirects'))
    assert.ok(!graph.nodes.some(n => n.id === 'route:/home'))
  })
})

test('static map projections expand literal seeds without executing arbitrary callbacks', async () => {
  await fixture({
    'src/router/basic.ts': `import { menu } from '../features/account/menu';
      const Home = () => import('../pages/Home.vue');
      const sections = {'profile': () => import('../pages/Profile.vue')};
      const seeds = [{path:'home',name:'home',component:Home},{path:'old',name:'old',redirect:'/home'}];
      const generated = seeds.map((route) => { if ('redirect' in route) return {path:route.path, name:route.name, redirect:route.redirect}; return {path:route.path, name:route.name, component:route.component} });
      const accountRoutes = menu.map((item) => ({path:item.path,name:item.routeName,component:sections[item.id]}));
      export const basicRoutes = [{path:'/',children:[...generated,{path:'account',children:accountRoutes}]}];`,
    'src/features/account/menu.ts': `export const menu = [{id:'profile',path:'me',routeName:'account-me'}]`,
    'src/pages/Home.vue': '<template><main /></template>',
    'src/pages/Profile.vue': '<template><main /></template>',
  }, async root => {
    const graph = await analyzeSource(root)
    for (const id of ['route:/home', 'route:/old', 'route:/account/me']) assert.ok(graph.nodes.some(n => n.id === id), id)
    assert.ok(graph.edges.some(e => e.source === 'route:/home' && e.target === 'file:src/pages/Home.vue' && e.type === 'renders'))
    assert.ok(graph.edges.some(e => e.source === 'route:/account/me' && e.target === 'file:src/pages/Profile.vue' && e.type === 'renders'))
    assert.ok(graph.edges.some(e => e.source === 'route:/old' && e.target === 'route:/home' && e.type === 'redirects'))
    assert.equal(graph.coverage.partial, true)
    assert.match(graph.coverage.warnings.join(' '), /静态 map 投影/)
  })
})

test('map expressions with computed paths are left unknown', async () => {
  await fixture({
    'src/router/routes.ts': `const seeds=[{path:'private'}]; export const routes=seeds.map(item=>({path:prefix+item.path}))`,
  }, async root => {
    const graph = await analyzeSource(root)
    assert.equal(graph.coverage.routes, 0)
    assert.equal(graph.coverage.partial, true)
  })
})

test('Next.js default App and Pages routers are derived conservatively', async () => {
  await fixture({
    'package.json': '{"dependencies":{"next":"15"}}',
    'src/app/page.tsx': 'export default function Page() { return null }',
    'src/app/(marketing)/about/page.tsx': 'export default function Page() { return null }',
    'src/app/docs/[...slug]/page.tsx': 'export default function Page() { return null }',
    'src/app/@dialog/private/page.tsx': 'export default function Page() { return null }',
    'src/app/homepage.tsx': 'export default function NotPage() { return null }',
    'src/pages/blog/[id].tsx': 'export default function Page() { return null }',
    'src/pages/api/secret.ts': 'export default function handler() {}',
  }, async root => {
    const graph = await analyzeSource(root), ids = new Set(graph.nodes.map(n => n.id))
    for (const id of ['route:/', 'route:/about', 'route:/docs/:slug+', 'route:/blog/:id']) assert.ok(ids.has(id), id)
    for (const id of ['route:/private', 'route:/home', 'route:/api/secret']) assert.ok(!ids.has(id), id)
    assert.equal(graph.coverage.routeDefinitions, 4)
    assert.equal(graph.coverage.partial, true)
    assert.match(graph.coverage.warnings.join(' '), /文件路由/)
  })
})

test('Nuxt default pages are derived without treating arbitrary Vue directories as routes', async () => {
  await fixture({
    'package.json': '{"devDependencies":{"nuxt":"3"}}',
    'pages/index.vue': '<template />',
    'pages/items/[id].vue': '<template />',
    'pages/docs/[...slug].vue': '<template />',
    'src/components/not-a-page.vue': '<template />',
  }, async root => {
    const graph = await analyzeSource(root), ids = new Set(graph.nodes.map(n => n.id))
    for (const id of ['route:/', 'route:/items/:id', 'route:/docs/:slug*']) assert.ok(ids.has(id), id)
    assert.ok(!ids.has('route:/not-a-page'))
    assert.equal(graph.coverage.routeDefinitions, 3)
    assert.equal(graph.coverage.partial, true)
  })
})

test('cycles and dynamic route expressions report partial coverage without executing project code', async () => {
  await fixture({
    'src/router/routes.ts': `const cycle = [...cycle]; export const routes = [{path:'/a', children:cycle}, {path:prefix + '/secret'}, ...unknown]`,
  }, async root => {
    const graph = await analyzeSource(root)
    assert.ok(graph.nodes.some(n => n.id === 'route:/a'))
    assert.equal(graph.coverage.partial, true)
    assert.ok(graph.coverage.unknown > 0)
    assert.ok(!JSON.stringify(graph).includes("prefix +"))
  })
})

test('unsupported projects and source limits are reported; secrets and symlinks are not traversed', async () => {
  await fixture({
    'src/router/routes.ts': `export const routes = [{path:'/login?token=PRIVATE_TOKEN', component: () => import('../private.vue')}]`,
    'src/private.vue': '<template>DO_NOT_INCLUDE_TEXT</template>',
    '.env': 'PRIVATE_ENV=DO_NOT_INCLUDE',
  }, async root => {
    await symlink(os.tmpdir(), path.join(root, 'src/outside'), 'dir')
    const graph = await analyzeSource(root)
    assert.equal(graph.coverage.partial, true)
    assert.equal(graph.coverage.routes, 0)
    assert.doesNotMatch(JSON.stringify(graph), /PRIVATE_TOKEN|PRIVATE_ENV|DO_NOT_INCLUDE/)
    const limited = await analyzeSource(root, { maxFiles: 1 })
    assert.equal(limited.coverage.partial, true)
  })
  await fixture({ 'src/main.js': 'export const value = 1' }, async root => {
    const graph = await analyzeSource(root)
    assert.equal(graph.coverage.partial, true)
    assert.match(graph.coverage.warnings.join(' '), /未发现/)
  })
})

test('source analysis respects an already aborted or subsequently aborted signal', async () => {
  const files = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`src/pages/file-${i}.vue`, '<template />']))
  files['src/router/routes.ts'] = "export const routes = [{path:'/'}]"
  await fixture(files, async root => {
    const early = new AbortController(); early.abort()
    await assert.rejects(analyzeSource(root, { signal: early.signal }), { name: 'AbortError' })
    const later = new AbortController()
    const analyzing = analyzeSource(root, { signal: later.signal })
    setTimeout(() => later.abort(), 0)
    await assert.rejects(analyzing, { name: 'AbortError' })
  })
})
