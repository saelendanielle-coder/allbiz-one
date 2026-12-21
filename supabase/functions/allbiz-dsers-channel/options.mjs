// Shared by the new draft, retries, product updates and channel reads.
// The private store currently accepts one variant, so an unambiguous single
// product value can supply a missing selection. Never guess between values.
export const plain = (s, n) => typeof s !== "string" ? "" : Array.from(s
  .replace(/<[^<>]{0,4096}>/g, " ").replace(/[<>\u0000-\u001f\u007f]/g, " ")
  .replace(/\s+/g, " ").trim()).slice(0, n).join("");

// No external request is made for an image. Pass through only public AliExpress product images.
function imageURL(s) {
  return typeof s === "string" && /^https:\/\/ae\d{2}\.alicdn\.com\/kf\/[A-Za-z0-9_-]{8,160}\.(?:jpg|jpeg|png|webp)$/.test(s) ? s : undefined;
}

const asList = x => x == null ? [] : Array.isArray(x) ? x : null;
const id = x => typeof x === "string" && /^[\w.:-]{1,128}$/.test(x) ? x : "";
const select = (items, key, name, keyField, nameField) => {
  const match = key && items.find(x => x[keyField] === key);
  return match || (name && items.find(x => x[nameField] === name)) || null;
};

export function variantDetails(source, v, stored = false) {
  const main = imageURL(source.mainImgUrl) || imageURL(source.medias?.[0]);
  const img = imageURL(v.imgUrl) || main;
  const specs = asList(source.options), choices = asList(v.options);
  if (!specs || !choices || specs.some(x => !x) || choices.some(x => !x)) return null;

  const pairs = [];
  const used = new Set();
  for (const spec of specs) {
    const link = select(choices, spec.optionId, spec.name, "optionId", "optionName");
    if (link && used.has(link)) return null;
    if (link) used.add(link);
    pairs.push([spec, link || {}]);
  }
  for (const link of choices) if (!used.has(link)) pairs.push([{}, link]);
  if (!pairs.length) pairs.push([{}, { optionName:"default", valueName:"default" }]);

  const options = [], links = [];
  for (const [spec, link] of pairs) {
    const name = plain(spec.name, 64) || plain(link.optionName, 64);
    if (!name || options.some(o => o.name === name) ||
        (link.optionName && plain(link.optionName, 64) !== name)) return null;
    const values = asList(spec.values);
    if (!values || values.some(x => !x)) return null;
    const selected = select(values, link.valueId, link.valueName, "valueId", "name") ||
      (values.length === 1 && !link.valueName && !link.valueId ? values[0] : null);
    if (values.length && !selected) return null;
    const value = plain(selected?.name, 100) || plain(link.valueName, 100);
    if (!value || (link.valueName && plain(link.valueName, 100) !== value)) return null;

    // Channel IDs belong to the draft. Keep established IDs when reading it back.
    const n = options.length + 1;
    const optionId = (stored && (id(spec.optionId) || id(link.optionId))) || "opt-" + n;
    const valueId = (stored && (id(selected?.valueId) || id(link.valueId))) || "val-" + n;
    const imgUrl = imageURL(link.imgUrl) || imageURL(selected?.imgUrl) || img;
    if (options.some(o => o.optionId === optionId)) return null;
    options.push({name, optionId, values:[{name:value, valueId, imgUrl}]});
    links.push({optionName:name, optionId, valueName:value, valueId, imgUrl});
  }
  const title = plain(v.title,160) || plain(links.map(o => o.valueName).join(" / "),160);
  return {main, img, title, options, links};
}

export function channelProduct(item) {
  if (item?.variants?.length !== 1 || !item.variants[0]) throw new Error("Missing private variant");
  const v = item.variants[0];
  const d = variantDetails(item, v, true);
  if (!d) throw new Error("Inconsistent private product options");
  return {...item, options:d.options, variants:[{...v, title:d.title, options:d.links}]};
}

// Only consider a provider echo verified when both sides contain the same selection.
export function optionsMatch(echo, product) {
  if (echo?.productId !== product.productId || echo.variants?.length !== 1 ||
      !Array.isArray(echo.options) || echo.options.length !== product.options.length) return false;
  const v = echo.variants[0];
  if (v?.variantId !== product.variants[0].variantId || !Array.isArray(v.options) ||
      v.options.length !== product.options.length) return false;
  return product.variants[0].options.every(link => {
    const spec = echo.options.find(s => s?.optionId === link.optionId && s.name === link.optionName);
    return Array.isArray(spec?.values) &&
      spec.values.some(value => value?.valueId === link.valueId && value.name === link.valueName) &&
      v.options.some(o => o?.optionId === link.optionId && o.optionName === link.optionName &&
        o.valueId === link.valueId && o.valueName === link.valueName);
  });
}
