import { cx } from "@/lib/ui/cx";
import { ratingDotClass } from "@/lib/ui/tones";

const POSITIONS = [1, 2, 3, 4, 5] as const;

interface RatingDotsProps {
  /** 1-5. */
  rating: number;
}

export function RatingDots({ rating }: RatingDotsProps) {
  return (
    <span role="img" aria-label={`Rated ${rating} of 5`} className="flex gap-[3px]">
      {POSITIONS.map((position) => (
        <span
          key={position}
          className={cx("h-3.5 w-3.5 rounded", ratingDotClass(rating, position))}
        />
      ))}
    </span>
  );
}
