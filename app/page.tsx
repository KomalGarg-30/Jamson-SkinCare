import Link from "next/link";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { ArrowRight, Check, Leaf, ShieldCheck, Sparkles } from "lucide-react";
import { banners, categories, products, reviews, settings, users } from "@/db/schema";
import { db } from "@/lib/db";
import { getSetupError } from "@/lib/env";
import { ProductCard, type ProductSummary } from "@/components/product-card";
import { CategoryCard } from "@/components/category-card";
import { StoreImage } from "@/components/store-image";

export const revalidate = 60;
const categorySlugs = ["skin-care", "hair-care", "body-care", "health-care"] as const;
const productFields = { id: products.id, name: products.name, slug: products.slug, price: products.price, rating: products.rating, reviewCount: products.reviewCount, stock: products.stock, categoryName: categories.name, categorySlug: categories.slug, image: sql<string | null>`(SELECT url FROM product_images WHERE product_id = ${products.id} ORDER BY is_main DESC, position ASC, created_at ASC, id ASC LIMIT 1)`, secondImage: sql<string | null>`(SELECT url FROM product_images WHERE product_id = ${products.id} ORDER BY is_main DESC, position ASC, created_at ASC, id ASC OFFSET 1 LIMIT 1)` };
export default async function HomePage() {
  const setupError = getSetupError();
  if (setupError) return <section className="container-page py-28 text-center"><p className="text-xs font-semibold uppercase tracking-[.2em] text-sage-dark">Setup required</p><h1 className="mt-4 font-serif text-4xl">Add your store configuration</h1><p className="mx-auto mt-4 max-w-xl text-sm leading-6 text-ink/60">{setupError} Review README.md, then restart the app.</p></section>;
  const [categoryList, heroRows, bestsellers, arrivals, reviewRows, settingRows] = await Promise.all([
    db.select().from(categories).where(and(eq(categories.isActive, true), inArray(categories.slug, categorySlugs))).orderBy(asc(categories.name)),
    db.select().from(banners).where(eq(banners.isActive, true)).orderBy(asc(banners.position)).limit(1),
    db.select(productFields).from(products).innerJoin(categories, eq(products.categoryId, categories.id)).where(and(eq(products.isActive, true), eq(products.featured, true))).orderBy(desc(products.reviewCount), desc(products.createdAt)).limit(8),
    db.select(productFields).from(products).innerJoin(categories, eq(products.categoryId, categories.id)).where(eq(products.isActive, true)).orderBy(desc(products.createdAt)).limit(8),
    db.select({
      firstName: sql<string>`split_part(${users.name}, ' ', 1)`, rating: reviews.rating, body: reviews.body,
      isVerified: sql<boolean>`${reviews.orderId} IS NOT NULL`,
    }).from(reviews).innerJoin(users, eq(reviews.userId, users.id)).orderBy(desc(reviews.createdAt)).limit(3),
    db.select().from(settings),
  ]);
  const setting = Object.fromEntries(settingRows.map((item) => [item.key, item.value]));
  const hero = heroRows[0]; const featured = bestsellers.length >= 4 ? bestsellers : [];
  const spotlightCategory = categoryList.find((category) => category.slug === "skin-care") || categoryList[0];
  const trustShipping = setting.free_shipping_threshold ? `Free shipping above ₹${(Number(setting.free_shipping_threshold) / 100).toLocaleString("en-IN")}` : "Free shipping above ₹999";
  const card = (product: typeof bestsellers[number]) => <ProductCard key={product.id} product={product as ProductSummary} />;
  return <div className="home-page">{setting.announcement_text && <div className="bg-sage-dark px-4 py-2.5 text-center text-xs font-medium tracking-wide text-white">{setting.announcement_text}</div>}
    <section className="home-hero container-page grid items-center gap-8 py-8 sm:py-12 md:min-h-[min(760px,calc(100vh-4rem))] md:grid-cols-[.9fr_1.1fr] md:gap-12 md:py-16">
      <div className="max-w-xl py-4 md:py-12"><p className="hero-kicker eyebrow mb-5">Thoughtful care, every day</p><h1 className="max-w-lg text-5xl leading-[1.02] sm:text-6xl md:text-7xl">{setting.homepage_headline || hero?.title || "Feel good in the skin you're in."}</h1><p className="mt-6 max-w-lg text-base leading-7 text-ink/70 sm:text-lg sm:leading-8">{setting.homepage_subheadline || hero?.subtitle || "Simple, considered essentials for skin, hair, body and everyday wellness."}</p><div className="mt-8 flex flex-wrap gap-3"><Link className="button-primary" href={setting.homepage_primary_link || "/shop"}>Shop all <ArrowRight size={17} /></Link><Link className="button-secondary" href={setting.homepage_secondary_link || "/shop?category=skin-care"}>Shop skin care</Link></div><div className="mt-8 grid grid-cols-1 gap-3 border-t border-ink/10 pt-5 text-xs text-ink/70 sm:grid-cols-3"><span className="flex items-center gap-2"><Check size={16} className="shrink-0 text-sage" />{trustShipping}</span><span className="flex items-center gap-2"><Check size={16} className="shrink-0 text-sage" />Easy 7-day returns</span><span className="flex items-center gap-2"><Check size={16} className="shrink-0 text-sage" />Secure payments</span></div></div>
      <div className="hero-visual relative">
        <div className="hero-image relative overflow-hidden bg-sand"><img src={hero?.imageUrl || "/images/home-hero.svg"} alt={hero?.title || "Illustrated skincare bottles and cream jar with botanical leaves"} width={1200} height={800} fetchPriority="high" decoding="async" className="aspect-[3/2] w-full object-cover" /></div>
        {spotlightCategory && <Link href={`/shop?category=${spotlightCategory.slug}`} aria-label={`Explore ${spotlightCategory.name}`} className="hero-spotlight">
          <span className="hero-spotlight-image"><StoreImage src={spotlightCategory.imageUrl} alt="" width={72} height={80} /></span>
          <span className="hero-spotlight-copy"><span className="hero-spotlight-label">Explore a collection</span><span className="hero-spotlight-name">{spotlightCategory.name}</span><span className="hero-spotlight-action">Shop collection</span></span>
          <span className="hero-spotlight-arrow"><ArrowRight size={16} /></span>
        </Link>}
      </div>
    </section>
    <section className="container-page py-12 sm:py-16"><div className="mb-7 flex items-end justify-between sm:mb-8"><div><p className="eyebrow">Explore</p><h2 className="mt-2 text-3xl sm:text-4xl">Shop by category</h2></div><Link href="/shop" className="hidden text-sm font-semibold text-sage-dark sm:block">View all <ArrowRight size={15} className="inline" /></Link></div><div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-5">{categoryList.map((category) => <CategoryCard key={category.id} category={category} />)}</div></section>
    {featured.length > 0 && <ProductSection title="Bestsellers" href="/shop?sort=popular" products={featured} render={card} />}
    {arrivals.length > 0 && <ProductSection title="New arrivals" href="/shop?sort=newest" products={arrivals.slice(0, 8)} render={card} muted />}
    <section className="container-page py-12 sm:py-16"><div className="doctor-banner grid gap-8 overflow-hidden rounded-[2rem] bg-sage-dark px-6 py-9 text-white sm:px-10 sm:py-12 md:grid-cols-[1fr_auto] md:items-center md:px-14"><div><p className="text-xs font-semibold uppercase tracking-[.2em] text-white/70">A little guidance</p><h2 className="mt-3 max-w-xl text-3xl leading-tight sm:text-4xl">Find a doctor and a time that works for you.</h2><p className="mt-4 max-w-xl text-sm leading-6 text-white/75">Explore the doctor directory and book a consultation when you are ready.</p></div><Link className="button-secondary w-fit border-white/30 bg-white text-sage-dark hover:bg-cream" href="/doctors">Meet our doctors <ArrowRight size={17} /></Link></div></section>
    <section className="container-page py-8 sm:py-12"><div className="grid gap-7 rounded-[2rem] border border-ink/5 bg-[#f0ece2] px-6 py-8 sm:grid-cols-3 sm:px-10 sm:py-10"><PromiseFeature icon={<Leaf />} title="Thoughtful formulas" text="Ingredients that earn their place." /><PromiseFeature icon={<Sparkles />} title="Everyday easy" text="Care without the fuss." /><PromiseFeature icon={<ShieldCheck />} title="Cared for by people" text="Here when you need us." /></div></section>
    {reviewRows.length > 0 && <section className="container-page py-8"><p className="eyebrow">Real routines</p><h2 className="mt-2 text-3xl sm:text-4xl">Kind words</h2><div className="mt-7 grid gap-4 md:grid-cols-3">{reviewRows.map((review) => <blockquote key={`${review.firstName}-${review.body}`} className="rounded-2xl border border-ink/5 bg-white p-6 shadow-sm"><p className="text-amber-600">{"★".repeat(review.rating)}</p><p className="mt-4 leading-7 text-ink/75">“{review.body}”</p><footer className="mt-5 text-sm font-medium">{review.firstName}{review.isVerified && " · Verified purchase"}</footer></blockquote>)}</div></section>}
  </div>;
}
function ProductSection<T extends { id: string }>({ title, href, products: items, render, muted = false }: { title: string; href: string; products: T[]; render: (product: T) => React.ReactNode; muted?: boolean }) { return <section className={muted ? "bg-white py-16" : "container-page py-16"}><div className={muted ? "container-page" : ""}><div className="mb-8 flex items-end justify-between"><h2 className="font-serif text-4xl">{title}</h2><Link href={href} className="text-sm text-sage-dark">View all <ArrowRight size={15} className="inline" /></Link></div><div className="scroll-snap-row flex snap-x gap-4 overflow-x-auto pb-3 sm:grid sm:grid-cols-2 lg:grid-cols-4">{items.map((product) => <div key={product.id} className="min-w-[72%] snap-start sm:min-w-0">{render(product)}</div>)}</div></div></section>; }
function PromiseFeature({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) { return <div className="flex gap-3"><span className="text-sage-dark">{icon}</span><div><h3 className="font-medium">{title}</h3><p className="mt-1 text-sm text-ink/60">{text}</p></div></div>; }
