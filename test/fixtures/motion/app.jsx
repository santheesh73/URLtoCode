import { createRoot } from 'react-dom/client';
import { motion, useScroll, useTransform } from 'motion/react';

function App() {
  const { scrollYProgress } = useScroll();
  const x = useTransform(scrollYProgress, [0, 1], [0, 160]);
  return (
    <>
      <motion.div className="bar" style={{ scaleX: scrollYProgress }} />
      <section>
        <motion.h1 initial={{ opacity: 0, y: 60 }} animate={{ opacity: 1, y: 0 }} transition={{ type: 'spring', stiffness: 120, damping: 14 }}>Kiln</motion.h1>
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.3 }}>Stoneware thrown, glazed and fired in one room.</motion.p>
      </section>
      <section>
        <motion.h2 initial={{ opacity: 0, x: -60 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ duration: 0.6, ease: 'easeOut' }}>This month from the wheel</motion.h2>
        <div className="pots">
          {['Bowl', 'Jug', 'Vase'].map((name, i) => (
            <motion.div key={name} className="pot" initial={{ opacity: 0, y: 80 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, amount: 0.3 }}
              transition={{ type: 'spring', stiffness: 90, damping: 16, delay: i * 0.1 }} whileHover={{ scale: 1.05 }}>{name}</motion.div>
          ))}
        </div>
      </section>
      <section><h2>Drifts with the page</h2><motion.div className="drift" style={{ x }} /></section>
      <section>
        <motion.p initial={{ opacity: 0.1 }} whileInView={{ opacity: 1 }} transition={{ duration: 0.5 }}>Fades each time it comes into view.</motion.p>
      </section>
      <footer>Kiln, Canal Street</footer>
    </>
  );
}
createRoot(document.getElementById('root')).render(<App />);
