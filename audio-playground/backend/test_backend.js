// using global fetch

async function testBackend() {
    try {
        const res = await fetch('http://localhost:3009/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'openai/gpt-audio-mini',
                voice: 'alloy',
                output_format: 'wav',
                messages: [{ role: 'user', content: 'Say hello!' }],
                system_prompt: 'You are a test assistant.',
                temperature: 0.9,
                max_tokens: 128
            })
        });

        if (res.ok) {
            console.log('Backend response OK');
            const data = await res.json();
            console.log('Data:', JSON.stringify(data, null, 2));
        } else {
            console.error('Backend error:', res.status, await res.text());
        }
    } catch (err) {
        console.error('Fetch error:', err);
    }
}

testBackend();
