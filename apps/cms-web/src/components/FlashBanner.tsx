import { useEffect, useState } from 'react';
import { clearFlash, peekFlash } from '../lib/flash';
import { Banner } from '../ui';

/** The message the previous screen left (lib/flash), shown once on arrival. */
export function FlashBanner() {
  const [message, setMessage] = useState(peekFlash);
  useEffect(() => clearFlash(), []);
  if (message === null) return null;
  return (
    <Banner tone="ok" onDismiss={() => setMessage(null)}>
      {message}
    </Banner>
  );
}
