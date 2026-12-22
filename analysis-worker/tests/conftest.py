import pytest


def pytest_configure(config):
    config.addinivalue_line("markers", "real_vad: run with the real Silero VAD on a speech fixture")
