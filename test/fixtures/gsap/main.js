gsap.registerPlugin(ScrollTrigger);

gsap.timeline({ defaults: { ease: 'power3.out', duration: 0.8 } })
  .from('.eyebrow', { opacity: 0, y: 20 })
  .from('h1', { opacity: 0, y: 60 }, '-=0.5')
  .from('.lede', { opacity: 0, y: 30 }, '-=0.5')
  .from('.button', { opacity: 0, scale: 0.8, ease: 'back.out(1.7)', duration: 0.6 }, '-=0.4');

gsap.from('.r1', { opacity: 0, y: 50, duration: 0.7, ease: 'power2.out', scrollTrigger: { trigger: '.r1', start: 'top 80%' } });
gsap.from('.r2', { opacity: 0, x: -80, duration: 0.9, ease: 'power4.out', scrollTrigger: { trigger: '.r2', start: 'top 85%' } });
gsap.fromTo('.r3', { opacity: 0, clipPath: 'inset(0% 100% 0% 0%)' }, { opacity: 1, clipPath: 'inset(0% 0% 0% 0%)', duration: 1, ease: 'sine.inOut', scrollTrigger: { trigger: '.r3', start: 'top 75%' } });
gsap.from('.card', { opacity: 0, y: 70, duration: 0.7, stagger: 0.12, ease: 'power2.out', scrollTrigger: { trigger: '.cards', start: 'top 80%' } });

gsap.fromTo('.progress', { scaleX: 0 }, { scaleX: 1, ease: 'none', scrollTrigger: { start: 0, end: 'max', scrub: true } });
gsap.fromTo('.gauge i', { scaleX: 0 }, { scaleX: 1, ease: 'none', scrollTrigger: { trigger: '.panel', start: 'top top', end: '+=500', scrub: true, pin: true } });

gsap.from('.t1', { opacity: 0, x: 90, duration: 0.6, ease: 'power1.out', scrollTrigger: { trigger: '.t1', start: 'top 70%', toggleActions: 'play none none reverse' } });
gsap.from('.bell', { scale: 0.2, rotation: -40, duration: 1.4, ease: 'elastic.out(1, 0.3)', scrollTrigger: { trigger: '.bell', start: 'top 80%' } });
gsap.from('.l1', { opacity: 0, y: 40, duration: 0.5, ease: 'power2.out', immediateRender: false, scrollTrigger: { trigger: '.l1', start: 'top 75%' } });

gsap.to('.buoy', { y: -24, duration: 1.1, ease: 'sine.inOut', repeat: -1, yoyo: true });
gsap.to('.dial', { rotation: 360, duration: 8, ease: 'none', repeat: -1 });

ScrollTrigger.create({ start: 80, end: 99999, toggleClass: { targets: '#top', className: 'scrolled' } });
