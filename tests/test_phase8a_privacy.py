from pathlib import Path


def test_privacy_policy_explains_optional_directory_report_processing():
    policy = (Path(__file__).resolve().parents[1] / 'privacy-policy.html').read_text()
    assert '<h2>Directory reports</h2>' in policy
    section = policy.split('<h2>Directory reports</h2>', 1)[1].split('<h2>', 1)[0]
    assert 'Supabase' in section and 'submit' in section
    assert 'Do not include personal information' in section
    assert 'not published automatically' in section
