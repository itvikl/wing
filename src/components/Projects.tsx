import { getLocale, getTranslations } from 'next-intl/server';
import { getLocaleText } from '@/lib/content/store';
import { getPublishedProjects } from '@/lib/projects/store';
import { projectView } from '@/lib/projects/schema';
import type { ContentLocale } from '@/lib/content/schema';
import { localePath } from '@/lib/contact';
import { Sized } from '@/lib/textSize';
import { ProjectsGallery } from './ProjectsGallery';

/**
 * A card per published project, each opening that project's page: the
 * projects page, and (`home`) the strip under the home page's lead form,
 * where the flight's skip button lands.
 */
export async function Projects({ home = false }: { home?: boolean } = {}) {
  const t = await getTranslations('projects');
  const locale = (await getLocale()) as ContentLocale;
  const text = await getLocaleText(locale);
  // Text sizes aren't strings, so they're read off the content itself rather than through t().
  const sizes = text.projects.sizes;
  const items = (await getPublishedProjects()).map((project) => {
    const view = projectView(project, locale);
    return {
      title: view.name,
      location: view.area,
      image: view.heroImage || null,
      href: localePath(locale, `/projects/${project.slug}`),
      sold: project.sold,
      // The first sales figure that has a value ("67% sold", with its bar).
      status: view.status[0] ? { label: view.status[0].label, value: view.status[0].value, bar: view.status[0].bar } : null,
    };
  });
  // Nothing published: a plain message, without the section's heading. The
  // menus hide their link to this page too (see hasPublishedProjects), so
  // this only greets someone arriving by an old or typed URL.
  if (!items.length) {
    // On the home page the strip just isn't there (nor is the skip button).
    if (home) return null;
    return (
      <section id="projects" className="flex min-h-[60vh] items-center justify-center px-6 py-24">
        <p className="text-center text-xl text-neutral-200"><Sized scale={sizes?.empty}>{t('empty')}</Sized></p>
      </section>
    );
  }

  const gallery = (
    <ProjectsGallery
      eyebrow={t('eyebrow')}
      title={t('title')}
      viewDetailsLabel={t('viewDetails')}
      soldLabel={text.projects.pageSold ?? ''}
      sizes={sizes}
      items={items}
      report={home}
    />
  );
  // The projects page has its own dark backdrop (PageBackdrop); on the home
  // page the strip sits on the light page under the form and brings its own.
  return home ? <div className="bg-primary-dark">{gallery}</div> : gallery;
}
