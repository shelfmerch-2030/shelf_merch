import { Router } from 'express';
import { asyncHandler } from '../../utils/asyncHandler.js';
import {
  confirmPickerSelection,
  getPickerContext,
  listPickerProducts,
  preparePickerSelection,
} from './collectionPicker.js';

const router = Router();

function readToken(req) {
  return String(req.get('x-mcp-picker-token') || '').trim();
}

function sendHtml(res, status, html) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; img-src https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  );
  res.status(status).type('html').send(html);
}

export function pickerPageHtml() {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="referrer" content="no-referrer"/>
<title>Choose products · ShelfMerch</title>
<style>
body{margin:0;font-family:system-ui,sans-serif;color:#111;background:#f6f7f9}
main{max-width:1080px;margin:0 auto;padding:1rem 1rem 6rem}
h1{font-size:1.25rem;margin:0 0 .25rem}
.mut{color:#555;font-size:.9rem}
.err{color:#b00020}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:.75rem;margin-top:1rem}
.card{background:#fff;border:1px solid #e4e4e7;border-radius:12px;overflow:hidden;display:flex;flex-direction:column}
.media{height:140px;background:#fafafa;display:flex;align-items:center;justify-content:center}
.media img{max-width:100%;max-height:140px;object-fit:contain}
.body{padding:.7rem .75rem  .8rem;display:flex;flex-direction:column;gap:.25rem;flex:1}
.name{font-weight:700;font-size:.95rem}
.price{font-weight:700}
button{font:inherit;cursor:pointer}
.select{margin-top:auto;border:1px solid #111;background:#fff;border-radius:8px;padding:.45rem .6rem;font-weight:600}
.select[aria-pressed="true"]{background:#111;color:#fff}
.bar{position:sticky;bottom:0;background:#fff;border-top:1px solid #e4e4e7;padding:.75rem 1rem;display:flex;gap:.75rem;align-items:center;justify-content:space-between}
.bar button{background:#111;color:#fff;border:0;border-radius:8px;padding:.7rem 1rem;font-weight:700}
.bar button:disabled{opacity:.45}
.tray{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.75rem}
.chip{display:inline-flex;gap:.35rem;align-items:center;background:#fff;border:1px solid #ddd;border-radius:999px;padding:.2rem .55rem;font-size:.85rem}
.fields{display:grid;gap:.5rem;margin:.75rem 0}
label{font-size:.85rem;font-weight:600}
input,select{font:inherit;padding:.5rem .6rem;border:1px solid #ccc;border-radius:8px;width:100%;max-width:28rem}
.review{display:grid;gap:.6rem}
.hidden{display:none}
</style></head><body>
<main>
<h1>Choose products</h1>
<p class="mut" id="status">Loading ShelfMerch products…</p>
<p class="err" id="error" hidden></p>
<div id="chooser">
<div class="fields">
<label for="collection-name">Collection name</label>
<input id="collection-name" maxlength="160" autocomplete="off"/>
<label for="store" id="store-label">Store</label>
<select id="store"></select>
</div>
<div class="tray" id="tray"></div>
<div class="grid" id="products"></div>
</div>
<div id="review" class="hidden"></div>
<div id="done" class="hidden"></div>
</main>
<div class="bar" id="bar">
<p class="mut" id="count">0 selected</p>
<button type="button" id="continue" disabled>Continue with selected products</button>
</div>
<script>
(function () {
  var error = document.getElementById('error');
  var status = document.getElementById('status');
  var products = document.getElementById('products');
  var tray = document.getElementById('tray');
  var count = document.getElementById('count');
  var continueButton = document.getElementById('continue');
  var nameInput = document.getElementById('collection-name');
  var storeSelect = document.getElementById('store');
  var chooser = document.getElementById('chooser');
  var review = document.getElementById('review');
  var done = document.getElementById('done');
  var bar = document.getElementById('bar');
  var hash = String(location.hash || '');
  var match = /(?:^|[&#])pickerToken=([^&]+)/.exec(hash);
  var token = match ? decodeURIComponent(match[1]) : '';
  if (history.replaceState) history.replaceState(null, '', location.pathname + location.search);
  var selected = new Map();
  var limit = 50;
  var shopLocked = false;
  var deferShop = false;
  var seen = new Set();
  function showError(message) {
    error.hidden = !message;
    error.textContent = message || '';
  }
  function money(value) {
    return '₹' + Math.round(Number(value) || 0);
  }
  function httpsImage(url) {
    try {
      var parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return '';
      return parsed.href;
    } catch (e) { return ''; }
  }
  function api(path, options) {
    var request = options || {};
    request.headers = Object.assign({ 'x-mcp-picker-token': token }, request.headers || {});
    return fetch(location.pathname.replace(/\\/$/, '') + path, request).then(function (response) {
      return response.json().then(function (body) {
        if (!response.ok) {
          var message = body && body.error && body.error.message ? body.error.message : 'The product picker could not continue.';
          throw new Error(message);
        }
        return body;
      });
    });
  }
  function updateCount() {
    count.textContent = selected.size + ' selected';
    continueButton.disabled = selected.size < 1 || !nameInput.value.trim() || (!deferShop && !storeSelect.value);
    tray.replaceChildren();
    selected.forEach(function (product) {
      var chip = document.createElement('span');
      chip.className = 'chip';
      var label = document.createElement('span');
      label.textContent = product.name;
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.addEventListener('click', function () {
        selected.delete(product.id);
        var button = products.querySelector('[data-product-id="' + product.id + '"]');
        if (button) { button.setAttribute('aria-pressed', 'false'); button.textContent = 'Select'; }
        updateCount();
      });
      chip.append(label, remove);
      tray.append(chip);
    });
  }
  function addCard(product) {
    if (seen.has(product.id)) return;
    seen.add(product.id);
    var card = document.createElement('article');
    card.className = 'card';
    var media = document.createElement('div');
    media.className = 'media';
    var imageUrl = httpsImage(product.primaryImageUrl);
    if (imageUrl) {
      var image = document.createElement('img');
      image.alt = product.name || 'Product';
      image.src = imageUrl;
      media.append(image);
    } else {
      var fallback = document.createElement('p');
      fallback.className = 'mut';
      fallback.textContent = 'Image unavailable';
      media.append(fallback);
    }
    var body = document.createElement('div');
    body.className = 'body';
    var name = document.createElement('p');
    name.className = 'name';
    name.textContent = product.name || 'Catalog product';
    var category = document.createElement('p');
    category.className = 'mut';
    category.textContent = product.category || '';
    var price = document.createElement('p');
    price.className = 'price';
    price.textContent = money(product.sellingPriceInr);
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'select';
    button.dataset.productId = product.id;
    button.textContent = selected.has(product.id) ? 'Selected' : 'Select';
    button.setAttribute('aria-pressed', selected.has(product.id) ? 'true' : 'false');
    button.addEventListener('click', function () {
      if (selected.has(product.id)) selected.delete(product.id);
      else if (selected.size >= limit) {
        showError('A draft collection can include ' + limit + ' products. Remove one to choose a different product. The rest of the catalog stays in this list.');
        return;
      } else selected.set(product.id, product);
      button.textContent = selected.has(product.id) ? 'Selected' : 'Select';
      button.setAttribute('aria-pressed', selected.has(product.id) ? 'true' : 'false');
      showError('');
      updateCount();
    });
    body.append(name, category, price, button);
    card.append(media, body);
    products.append(card);
  }
  function loadPages(page, totalPages, total) {
    return api('/products?page=' + page).then(function (body) {
      (body.items || []).forEach(addCard);
      var loaded = seen.size;
      var matches = body.pagination && body.pagination.total ? body.pagination.total : total;
      status.textContent = 'Showing ' + loaded + ' of ' + matches + ' ShelfMerch products.';
      var pages = body.pagination && body.pagination.totalPages ? body.pagination.totalPages : totalPages;
      if (page < pages && loaded < 500) return loadPages(page + 1, pages, matches);
      if (loaded < matches) {
        var more = document.createElement('button');
        more.type = 'button';
        more.textContent = 'Show more products';
        more.addEventListener('click', function () {
          more.remove();
          loadPages(page + 1, pages, matches).catch(function (err) { showError(err.message); });
        });
        products.append(more);
      }
      return null;
    });
  }
  function showReview(preview) {
    chooser.classList.add('hidden');
    review.classList.remove('hidden');
    review.replaceChildren();
    var title = document.createElement('h2');
    title.textContent = 'Review ' + preview.products.length + ' products';
    var note = document.createElement('p');
    note.textContent = 'Confirming saves "' + preview.name + '" as a draft for ' + (preview.shopName || 'the selected store') + '. It is not published.';
    review.append(title, note);
    var list = document.createElement('div');
    list.className = 'review';
    preview.products.forEach(function (product) {
      var row = document.createElement('article');
      row.className = 'card';
      var name = document.createElement('p');
      name.className = 'name';
      name.textContent = product.name;
      var category = document.createElement('p');
      category.className = 'mut';
      category.textContent = product.category || '';
      var price = document.createElement('p');
      price.className = 'price';
      price.textContent = money(product.sellingPriceInr);
      var imageUrl = httpsImage(product.primaryImageUrl);
      if (imageUrl) {
        var image = document.createElement('img');
        image.alt = product.name;
        image.src = imageUrl;
        row.append(image);
      }
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'select';
      remove.textContent = 'Remove';
      remove.addEventListener('click', function () {
        selected.delete(product.id);
        review.classList.add('hidden');
        chooser.classList.remove('hidden');
        continueButton.onclick = null;
        continueButton.textContent = 'Continue with selected products';
        updateCount();
      });
      row.append(name, category, price, remove);
      list.append(row);
    });
    review.append(list);
    continueButton.textContent = 'Confirm and save draft';
    continueButton.disabled = false;
    continueButton.onclick = function () {
      continueButton.disabled = true;
      api('/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).then(function (saved) {
        review.classList.add('hidden');
        bar.classList.add('hidden');
        done.classList.remove('hidden');
        var heading = document.createElement('h2');
        heading.textContent = 'Draft saved';
        var message = document.createElement('p');
        message.textContent = saved.name + ' is a draft with ' + saved.productCount + ' products. It is not published. Return to ChatGPT.';
        done.append(heading, message);
        status.textContent = 'Draft saved.';
      }).catch(function (err) {
        continueButton.disabled = false;
        showError(err.message);
      });
    };
  }
  if (!token) {
    showError('This picker link is missing its secure token. Ask your assistant for a new link.');
    continueButton.disabled = true;
    return;
  }
  nameInput.addEventListener('input', updateCount);
  storeSelect.addEventListener('change', updateCount);
  continueButton.addEventListener('click', function () {
    if (continueButton.textContent !== 'Continue with selected products') return;
    showError('');
    continueButton.disabled = true;
    api('/prepare', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({
        catalogProductIds: Array.from(selected.keys()),
        name: nameInput.value.trim(),
      }, storeSelect.value ? { shopId: storeSelect.value } : {})),
    }).then(function (result) {
      showReview(result.preview);
    }).catch(function (err) {
      continueButton.disabled = false;
      showError(err.message);
    });
  });
  api('/context').then(function (context) {
    limit = context.productLimit || limit;
    shopLocked = Boolean(context.shopLocked);
    deferShop = Boolean(context.deferShop);
    if (context.collectionName) nameInput.value = context.collectionName;
    if (deferShop) {
      storeSelect.hidden = true;
      document.getElementById('store-label').hidden = true;
    }
    storeSelect.replaceChildren();
    (context.shops || []).forEach(function (shop) {
      var option = document.createElement('option');
      option.value = shop.id;
      option.textContent = shop.name;
      storeSelect.append(option);
    });
    if (context.shopId) storeSelect.value = context.shopId;
    if (shopLocked) storeSelect.disabled = true;
    if (context.status === 'consumed') {
      status.textContent = 'This picker already saved a draft. Return to ChatGPT.';
      continueButton.disabled = true;
      return null;
    }
    status.textContent = 'Loading ' + context.matchCount + ' products…';
    return loadPages(1, 1, context.matchCount);
  }).catch(function (err) { showError(err.message); });
})();
</script>
</body></html>`;
}

router.get('/:ticketId/context', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await getPickerContext({ ticketId: req.params.ticketId, token: readToken(req) }));
}));

router.get('/:ticketId/products', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await listPickerProducts({
    ticketId: req.params.ticketId,
    token: readToken(req),
    page: req.query.page,
  }));
}));

router.post('/:ticketId/prepare', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await preparePickerSelection({
    ticketId: req.params.ticketId,
    token: readToken(req),
    input: req.body,
  }));
}));

router.post('/:ticketId/confirm', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(await confirmPickerSelection({ ticketId: req.params.ticketId, token: readToken(req) }));
}));

router.get('/:ticketId', asyncHandler(async (req, res) => {
  sendHtml(res, 200, pickerPageHtml());
}));

export default router;
