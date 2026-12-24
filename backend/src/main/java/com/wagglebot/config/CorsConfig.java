package com.wagglebot.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;
import org.springframework.web.filter.CorsFilter;

import java.util.Arrays;
import java.util.List;

@Configuration
public class CorsConfig {

    /**
     * 허용 Origin 패턴(CSV). 기본은 localhost 만이다. tailnet 주소는 배포 환경의
     * APP_CORS_ALLOWED_ORIGINS 로 준다. "*" 는 쓰지 않는다(인증 없는 API).
     * (Next.js 프록시가 브라우저 Origin을 백엔드로 전달하므로 프록시 경유라도 CORS 검사 대상.)
     * allowCredentials=true 와 함께 쓰려면 setAllowedOrigins("*")는 불가 →
     * setAllowedOriginPatterns 사용(매칭된 실제 Origin을 응답에 반사).
     */
    @Value("${app.cors-allowed-origins:http://localhost:[3000,8080]}")
    private String allowedOriginPatterns;

    @Bean
    public CorsFilter corsFilter() {
        List<String> patterns = Arrays.stream(allowedOriginPatterns.split(",(?![^\\[]*\\])"))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .toList();

        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOriginPatterns(patterns);
        config.setAllowedMethods(List.of("GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"));
        config.setAllowedHeaders(List.of("*"));
        config.setAllowCredentials(true);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", config);
        return new CorsFilter(source);
    }
}
