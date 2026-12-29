import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { cache } from "react";
import { getShared } from "../../../lib/firebase-admin";
import { SharedAnswer } from "../../Home";

type Props = { params: Promise<{ id: string }> };

const load = cache(async (id: string) => {
  await connection();
  return getShared(id);
});

// People see it because someone sent them the link; search engines are asked to leave it out.
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const a = await load((await params).id).catch(() => null);
  const title = a ? String(a.q).slice(0, 120) : "La Tafti";
  const description = "The scholars' own answers, each opening on video at the moment they were said.";
  return {
    title: a ? `${title} · La Tafti` : title,
    description,
    robots: { index: false },
    openGraph: { title, description, siteName: "La Tafti", type: "article", images: [{ url: "/share.png", width: 1200, height: 630 }] },
    twitter: { card: "summary_large_image", title, description, images: ["/share.png"] },
  };
}

export default function Page({ params }: Props) {
  return (
    <Suspense>
      <Shared params={params} />
    </Suspense>
  );
}

async function Shared({ params }: Props) {
  return <SharedAnswer saved={(await load((await params).id)) as Parameters<typeof SharedAnswer>[0]["saved"]} />;
}
