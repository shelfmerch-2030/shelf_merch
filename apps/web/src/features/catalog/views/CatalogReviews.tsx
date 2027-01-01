import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Star } from "lucide-react";
import "./catalog-reviews.css";

const reviews = [
  ["saivamsi krishnareddy", "Really liked the quality ... Surely recommend."],
  ["sandeep kumar", "THANK YOU SHELF MERCH QUALITY OF T SHIRT IS GOOD AND DELIVERED ON TIME \uD83D\uDE0D \uD83D\uDE0D"],
  ["Mohd Ifteqar", "Best place for customisation got best product and high quality products in time"],
  ["Mohd Ikram", "Good quality tshirt printing. Highly recommend"],
];

export function CatalogReviews() {
  const [first, setFirst] = useState(0);
  const startX = useRef<number | null>(null);
  function move(step: number) {
    setFirst(index => (index + step + reviews.length) % reviews.length);
  }

  return (
    <section className="sm-cat-section sm-reviews" aria-labelledby="sm-reviews-title">
      <div className="sm-best-collections__inner">
        <h2 id="sm-reviews-title" className="sm-sale-carousel__title">
          Rated 4.6 from 138 Google reviews
        </h2>
        <div className="sm-reviews__carousel">
          <div
            className="sm-reviews__cards"
            aria-live="polite"
            onPointerDown={event => {
              if (event.pointerType === "touch") startX.current = event.clientX;
            }}
            onPointerCancel={() => { startX.current = null; }}
            onPointerUp={event => {
              if (startX.current === null) return;
              const delta = event.clientX - startX.current;
              startX.current = null;
              if (Math.abs(delta) > 45) move(delta < 0 ? 1 : -1);
            }}
          >
            {reviews.map((_, offset) => {
              const [author, quote] = reviews[(first + offset) % reviews.length];
              return (
                <article key={author}>
                  <div className="sm-reviews__stars" role="img" aria-label="5 out of 5 stars">
                    {[1, 2, 3, 4, 5].map(n => <Star key={n} size={17} fill="currentColor" aria-hidden="true" />)}
                  </div>
                  <h3>Google review</h3>
                  <blockquote>{quote}</blockquote>
                  <strong>{author}</strong>
                </article>
              );
            })}
          </div>
          <button type="button" aria-label="Previous review" onClick={() => move(-1)}><ChevronLeft /></button>
          <button type="button" aria-label="Next review" onClick={() => move(1)}><ChevronRight /></button>
        </div>
      </div>
    </section>
  );
}
