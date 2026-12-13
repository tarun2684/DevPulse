import { Button } from './Button';

export function LoadMore({
  hasMore,
  loading,
  onLoadMore,
}: {
  hasMore: boolean;
  loading?: boolean;
  onLoadMore: () => void;
}) {
  if (!hasMore) return null;
  return (
    <div className="flex justify-center py-4">
      <Button variant="secondary" onClick={onLoadMore} loading={loading}>
        Load more
      </Button>
    </div>
  );
}
