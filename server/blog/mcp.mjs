import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { articleSchema } from './schema.mjs';
import { CategoryError, categorySchema, categorySlug } from './categories.mjs';
import { decodeImage, maxImageInput, maxImageMiB, MediaError, mediaId } from './media.mjs';
import { BlogConflict } from './store.mjs';

const result = (value, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value, ...(isError ? { isError } : {}) });
const problem = (error) => result({ error }, true);
const id = z.number().int().positive();
const readOnly = { readOnlyHint: true, openWorldHint: false };

export async function handleMcp(request, body, { store, automation, importImage, canWrite, canPublish, writable, publishable, signal, mode, oauthEnabled }, respond) {
  const mcp = new McpServer({ name: 'ominicorp-journal', version: '1.0.0' });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: mode === 'json' });
  const register = (name, description, inputSchema, annotations, handler) => mcp.registerTool(name, { description, inputSchema, annotations, ...(oauthEnabled ? { _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['mcp'] }] } } : {}) }, async (data, extra) => {
    try { return await handler(data, extra); }
    catch (error) { return problem(error instanceof BlogConflict || error instanceof MediaError || error instanceof CategoryError ? error.message : 'Editorial operation failed.'); }
  });
  function writeAllowed() { const state = store.getSettings(); return state.mcp && state.mcpWrite && canWrite(); }
  function publishAllowed() { return writeAllowed() && store.getSettings().mcpPublish && canPublish(); }
  register('list_articles', 'List journal articles with Persian and English metadata and their combined page views (`views`) and `viewsByLanguage` (fa, en, unclassified). Drafts are only available when MCP write access is enabled.', z.object({ lang: z.enum(['fa', 'en']).default('fa'), query: z.string().max(100).default(''), section: categorySlug.optional(), state: z.enum(['draft', 'published']).optional(), page: z.number().int().min(1).max(10000).default(1) }), readOnly, ({ lang, query, section, state, page }) => {
    const { items, total } = store.list({ lang, query, section, state, page, size: 15, admin: writeAllowed() });
    return result({ total, page, items: items.map(({ fa, en, ...item }) => ({ ...item, fa: { ...fa, body: undefined }, en: { ...en, body: undefined } })) });
  });
  register('get_article', 'Read both complete language versions of an article and its SEO, publication details and combined page views (`views`) and `viewsByLanguage` (fa, en, unclassified).', z.object({ id }), readOnly, (input) => {
    const item = store.find(input.id);
    return item && (item.state === 'published' || writeAllowed()) ? result({ article: item }) : problem('Article not found.');
  });
  register('list_categories', 'List bilingual journal categories in display order, with article counts. Drafts count only with write access.', z.object({}), readOnly, () => result({ categories: store.categories(writeAllowed()) }));
  if (writable) {
    register('upload_image', `Save a PNG, JPEG or WebP (up to ${maxImageMiB} MiB). If you have a direct public HTTPS image link, pass url only; the server downloads the original. If you have file bytes, pass base64 only. For local files that the MCP client cannot encode or send, use authenticated POST /mcp/media with the raw file body. Use returned image.url as cover.src or as ![alt](url) in article text.`, z.object({ url: z.string().trim().url().max(4096).optional(), base64: z.string().min(4).max(maxImageInput).optional() }), { destructiveHint: false, openWorldHint: true }, async ({ base64, url }, extra) => {
      if (!writeAllowed()) return problem('Write access is disabled.');
      if (Boolean(url) === Boolean(base64)) return problem('Send exactly one input: url for a direct public HTTPS image, or base64 for file bytes.');
      const progressToken = extra._meta?.progressToken;
      const progress = async (amount, message) => {
        if (!url || mode !== 'sse' || progressToken === undefined || signal.aborted) return;
        await extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: amount, total: 2, message } }).catch(() => {});
      };
      await progress(0, 'Downloading the source image');
      const { data, declaredType } = url ? { data: await importImage(url, signal) } : decodeImage(base64);
      if (signal.aborted || !writeAllowed()) return problem('Upload was cancelled or write access was revoked.');
      const image = store.uploadImage(data, declaredType);
      await progress(2, 'Image saved');
      return result({ image });
    });
    register('list_images', 'List editorial media, including private uploads and the number of referencing articles.', z.object({ page: z.number().int().min(1).max(10000).default(1) }), readOnly, ({ page }) => writeAllowed() ? result({ page, ...store.listImages(page) }) : problem('Write access is disabled.'));
    register('get_image', 'Read an uploaded PNG, JPEG or WebP, including unpublished editorial images.', z.object({ id: z.string().regex(mediaId) }), readOnly, ({ id }) => {
      if (!writeAllowed()) return problem('Write access is disabled.');
      const image = store.getImage(id);
      return image ? { content: [{ type: 'image', mimeType: image.type, data: Buffer.from(image.data).toString('base64') }] } : problem('Image not found.');
    });
    register('delete_image', 'Remove an unused image. Images referenced by drafts or published articles cannot be removed.', z.object({ id: z.string().regex(mediaId) }), { idempotentHint: true, destructiveHint: true, openWorldHint: false }, ({ id }) => writeAllowed() ? result({ removed: store.removeImage(id) }) : problem('Write access is disabled.'));

    register('create_article', 'Create a bilingual draft. Use list_categories to choose the section slug. cover.src accepts an uploaded media URL or external HTTPS image; omit cover to use the journal default. Use publish_article to publish.', z.object({ article: articleSchema.omit({ state: true }) }), { destructiveHint: false, openWorldHint: false }, ({ article }) => writeAllowed() ? result({ article: store.save({ ...article, state: 'draft' }) }) : problem('Write access is disabled.'));
    register('update_article', 'Replace both language versions and metadata without changing publication state. Omit cover to keep it; pass null to restore the default.', z.object({ id, article: articleSchema.omit({ state: true }) }), { idempotentHint: true, openWorldHint: false }, (input) => {
      if (!writeAllowed()) return problem('Write access is disabled.');
      const old = store.find(input.id);
      if (!old) return problem('Article not found.');
      if (old.state === 'published' && !publishAllowed()) return problem('Editing live content requires publishing access.');
      return result({ article: store.save({ ...input.article, state: old.state }, input.id) });
    });
    register('delete_article', 'Permanently remove an article and both translations.', z.object({ id }), { destructiveHint: true, openWorldHint: false }, (input) => {
      if (!writeAllowed()) return problem('Write access is disabled.');
      if (store.find(input.id)?.state === 'published' && !publishAllowed()) return problem('Removing live content requires publishing access.');
      return result({ removed: store.remove(input.id) });
    });
    if (store.getSettings().ai) register('generate_articles', 'Read current configured RSS/Atom feeds and create new bilingual drafts. Never publishes.', z.object({ limit: z.number().int().min(1).max(3).default(1) }), { destructiveHint: false, openWorldHint: true }, async ({ limit }) => writeAllowed() ? result(await automation.run({ articleLimit: limit })) : problem('Write access is disabled.'));
  }
  if (writable && publishable) {
    register('create_category', 'Create a bilingual category on the public journal. The slug is permanent.', z.object({ category: categorySchema }), { destructiveHint: false, openWorldHint: false }, ({ category }) => publishAllowed() ? result({ category: store.saveCategory(category) }) : problem('Publishing access is disabled.'));
    register('update_category', 'Update category titles, descriptions, theme and display order without changing its slug or articles.', z.object({ slug: categorySlug, category: categorySchema.omit({ slug: true }) }), { idempotentHint: true, openWorldHint: false }, ({ slug, category }) => {
      if (!publishAllowed()) return problem('Publishing access is disabled.');
      const updated = store.saveCategory({ ...category, slug }, slug);
      return updated ? result({ category: updated }) : problem('Category not found.');
    });
    register('delete_category', 'Delete an empty category. Articles are never removed or moved by this tool.', z.object({ slug: categorySlug }), { idempotentHint: true, destructiveHint: true, openWorldHint: false }, ({ slug }) => publishAllowed() ? result({ removed: store.removeCategory(slug) }) : problem('Publishing access is disabled.'));
    register('publish_article', 'Publish or unpublish both complete language versions at the same time.', z.object({ id, published: z.boolean() }), { idempotentHint: true, destructiveHint: true, openWorldHint: false }, (input) => {
      if (!publishAllowed()) return problem('Publishing access is disabled.');
      const item = store.find(input.id);
      return item ? result({ article: store.save({ ...item, state: input.published ? 'published' : 'draft' }, input.id) }) : problem('Article not found.');
    });
  }
  try { await mcp.connect(transport); await respond(await transport.handleRequest(request, { parsedBody: body })); }
  finally { await mcp.close(); }
}
