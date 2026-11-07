import DetailClient from './detail-client';

export default async function AgentDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return <DetailClient slug={slug} />;
}
